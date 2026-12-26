/**
 * HiDPI Web `<canvas>` terminal renderer hydrating `<Terminal>` (`[data-stx-terminal="1"]`)
 * elements in browser environments.
 *
 * Implements the exact same `dend` `libghostty-vt` `format: "runs"` + `patch` + lazy
 * `scrollback` + `meta` wire protocol as native `CraftMacTerminalView`, with:
 * - Incremental dirty-row partial redraws (~90% less canvas work during typing/blinking)
 * - Compact tuple run parsing (`[text, fg, bg, flags, url?]`) + fallback object parsing
 * - ANSI 0..15 live theme remapping (41 Rex palettes), 256-color, and 24-bit `#RRGGBB`
 * - Custom crisp vector light, heavy, double-line box-drawing & fractional block glyphs (`U+2500..U+259F`)
 * - Wide-character (`flags & 64`) column advancement & cursor alignment
 * - Bounded 4,000-row chunked lazy scrollback cache + scrollbar thumb + `den:scroll-state` pill events
 * - Active search match highlighting & auto-scroll (`data-active-match-line`)
 * - Drag selection, double-click word select, triple-click line select, `⌘C` copy
 * - OSC 8 hyperlink + plain-text `https?://` auto-link hover & Cmd/Ctrl+click open
 * - macOS muscle-memory editing (`⌥←/→` word jump, `⌘←/→` line bounds, `⌘⌫` kill line, `⌥⌫` kill word, `F1–F12`, `⇧Tab`)
 * - Cursor-synced hidden `<textarea>` IME proxy (CJK, dead-key accents, emoji picker)
 * - Mouse tracking forwarding (`op: "mouse"`) for alt-screen TUIs (`vim`, `htop`, `tmux`)
 * - Drag-and-drop file upload (`/api/upload`) & multiline paste safety guard
 */
import type { DenTerminalPalette } from './appearance'

export interface ParsedRun {
  text: string
  fg?: number | string | null
  bg?: number | string | null
  flags: number
  url?: string
}

export interface ParsedRow {
  wrapped: boolean
  runs: ParsedRun[]
}

export interface TerminalFrameState {
  cols: number
  rows: number
  viewportRows: ParsedRow[]
  scrollbackCache: Map<number, ParsedRow>
  scrollbackRowCount: number
  scrollOffsetRows: number
  cursorX: number
  cursorY: number
  cursorVisible: boolean
  cursorStyle: 'block' | 'bar' | 'underline'
  cursorBlink: boolean
  altScreen: boolean
  mouseTracking: boolean
  bracketedPaste: boolean
  lastSeq: number
}

export interface FrameApplyResult {
  changed: boolean
  fullRedraw: boolean
  dirtyRows: number[]
}

export interface SelectionRange {
  startRow: number
  startCol: number
  endRow: number
  endCol: number
}

const FLAG_BOLD = 1
const FLAG_ITALIC = 2
const FLAG_UNDERLINE = 4
const FLAG_STRIKE = 8
const FLAG_DIM = 16
const FLAG_INVERSE = 32
const FLAG_WIDE = 64

const SCROLLBACK_CHUNK = 120
const MAX_SCROLLBACK_CACHE = 4000
const URL_REGEX = /https?:\/\/[^\s"'<>)\]}]+/g

const DEFAULT_PALETTE: DenTerminalPalette = {
  background: '#171311',
  foreground: '#f5efe8',
  cursor: '#f25c19',
  selectionBackground: '#4b2a1c',
  selectionForeground: '#ffffff',
  ansi: [
    '#1f1a17', '#e5534b', '#57ab5a', '#e0a82e',
    '#539bf5', '#b083f0', '#39c5cf', '#d0c7be',
    '#635850', '#ff7b72', '#7ee787', '#f2cc60',
    '#79c0ff', '#d2a8ff', '#56d4dd', '#ffffff',
  ],
}

const FUNCTION_KEY_SEQS: Readonly<Record<string, string>> = {
  F1: '\x1BOP',
  F2: '\x1BOQ',
  F3: '\x1BOR',
  F4: '\x1BOS',
  F5: '\x1B[15~',
  F6: '\x1B[17~',
  F7: '\x1B[18~',
  F8: '\x1B[19~',
  F9: '\x1B[20~',
  F10: '\x1B[21~',
  F11: '\x1B[23~',
  F12: '\x1B[24~',
}

export function createInitialTerminalFrameState(): TerminalFrameState {
  return {
    cols: 80,
    rows: 24,
    viewportRows: [],
    scrollbackCache: new Map<number, ParsedRow>(),
    scrollbackRowCount: 0,
    scrollOffsetRows: 0,
    cursorX: 0,
    cursorY: 0,
    cursorVisible: true,
    cursorStyle: 'block',
    cursorBlink: true,
    altScreen: false,
    mouseTracking: false,
    bracketedPaste: false,
    lastSeq: 0,
  }
}

/** Detect an HTTP(S) URL spanning a column inside plain row text (auto-link fallback when OSC 8 isn't emitted). */
export function findUrlAtColumn(plain: string, col: number): string | null {
  if (!plain || col < 0 || col >= plain.length) return null
  URL_REGEX.lastIndex = 0
  let match = URL_REGEX.exec(plain)
  while (match) {
    const start = match.index
    const cleaned = match[0].replace(/[.,;:!?]+$/, '')
    const end = start + cleaned.length
    if (col >= start && col < end) return cleaned
    match = URL_REGEX.exec(plain)
  }
  return null
}

/** Parse a `dend` `format: "runs"` row (`{ r: [[text, fg, bg, flags, url?]], w }` or plain string). */
export function parseRunsRow(raw: unknown): ParsedRow {
  if (typeof raw === 'string') {
    return { wrapped: false, runs: [{ text: raw, fg: null, bg: null, flags: 0 }] }
  }
  if (!raw || typeof raw !== 'object') {
    return { wrapped: false, runs: [] }
  }
  const obj = raw as { w?: unknown, r?: unknown }
  const wrapped = obj.w === true
  const rawRuns = Array.isArray(obj.r) ? obj.r : []
  const runs: ParsedRun[] = []

  for (const item of rawRuns) {
    if (Array.isArray(item) && item.length >= 4) {
      const text = typeof item[0] === 'string' ? item[0] : ''
      const fg = item[1] === null || item[1] === undefined ? null : (item[1] as number | string)
      const bg = item[2] === null || item[2] === undefined ? null : (item[2] as number | string)
      const flags = typeof item[3] === 'number' ? item[3] : 0
      const url = typeof item[4] === 'string' && item[4] ? item[4] : undefined
      runs.push({ text, fg, bg, flags, url })
    }
    else if (item && typeof item === 'object') {
      const r = item as { t?: string, text?: string, fg?: number | string | null, bg?: number | string | null, f?: number, flags?: number, u?: string, url?: string }
      runs.push({
        text: typeof r.t === 'string' ? r.t : (typeof r.text === 'string' ? r.text : ''),
        fg: r.fg ?? null,
        bg: r.bg ?? null,
        flags: typeof r.f === 'number' ? r.f : (typeof r.flags === 'number' ? r.flags : 0),
        url: r.u || r.url,
      })
    }
  }
  return { wrapped, runs }
}

function applySessionMeta(state: TerminalFrameState, sess: Record<string, any> | undefined): { cursorMoved: boolean, prevCursorY: number } {
  const prevCursorY = state.cursorY
  const prevCursorX = state.cursorX
  if (!sess || typeof sess !== 'object') return { cursorMoved: false, prevCursorY }
  if (typeof sess.cols === 'number' && sess.cols > 0) state.cols = sess.cols
  if (typeof sess.rows === 'number' && sess.rows > 0) state.rows = sess.rows
  const cur = sess.cursor as Record<string, any> | undefined
  if (cur && typeof cur === 'object') {
    if (typeof cur.x === 'number') state.cursorX = cur.x
    if (typeof cur.y === 'number') state.cursorY = cur.y
    if (typeof cur.visible === 'boolean') state.cursorVisible = cur.visible
    if (cur.style === 'block' || cur.style === 'bar' || cur.style === 'underline') state.cursorStyle = cur.style
    if (typeof cur.blink === 'boolean') state.cursorBlink = cur.blink
  }
  if (typeof sess.alt_screen === 'boolean') {
    state.altScreen = sess.alt_screen
    if (sess.alt_screen) state.scrollOffsetRows = 0
  }
  if (typeof sess.mouse_tracking === 'boolean') state.mouseTracking = sess.mouse_tracking
  if (typeof sess.bracketed_paste === 'boolean') state.bracketedPaste = sess.bracketed_paste
  if (typeof sess.scrollback_rows === 'number') {
    state.scrollbackRowCount = Math.max(0, sess.scrollback_rows)
    if (state.scrollOffsetRows > state.scrollbackRowCount) state.scrollOffsetRows = state.scrollbackRowCount
  }
  return { cursorMoved: state.cursorX !== prevCursorX || state.cursorY !== prevCursorY, prevCursorY }
}

/** Apply an incoming `dend` WebSocket message and report exact dirty rows for partial redraw. */
export function applyRunsFrameDetailed(state: TerminalFrameState, msg: Record<string, any>): FrameApplyResult {
  const type = String(msg.type || '')
  if (type === 'snapshot') {
    if (typeof msg.seq === 'number' && msg.seq > 0) state.lastSeq = msg.seq
    if (Array.isArray(msg.lines)) {
      state.viewportRows = msg.lines.map(parseRunsRow)
    }
    else if (typeof msg.content === 'string') {
      state.viewportRows = msg.content.split('\n').map(parseRunsRow)
    }
    applySessionMeta(state, msg.session as Record<string, any> | undefined)
    return { changed: true, fullRedraw: true, dirtyRows: [] }
  }
  if (type === 'patch') {
    if (typeof msg.seq === 'number' && msg.seq > 0) state.lastSeq = msg.seq
    const total = typeof msg.total === 'number' ? msg.total : 0
    let resized = false
    if (total > 0 && total !== state.viewportRows.length) {
      resized = true
      while (state.viewportRows.length < total) state.viewportRows.push({ wrapped: false, runs: [] })
      if (state.viewportRows.length > total) state.viewportRows.length = total
    }
    const dirty = new Set<number>()
    if (Array.isArray(msg.patches)) {
      for (const item of msg.patches) {
        if (Array.isArray(item) && item.length >= 2 && typeof item[0] === 'number') {
          const idx = item[0]
          if (idx >= 0 && idx < state.viewportRows.length) {
            state.viewportRows[idx] = parseRunsRow(item[1])
            dirty.add(idx)
          }
        }
      }
    }
    const { cursorMoved, prevCursorY } = applySessionMeta(state, msg.session as Record<string, any> | undefined)
    if (cursorMoved) {
      dirty.add(prevCursorY)
      dirty.add(state.cursorY)
    }
    const fullRedraw = resized || state.scrollOffsetRows > 0
    return { changed: true, fullRedraw, dirtyRows: [...dirty] }
  }
  if (type === 'scrollback') {
    const offset = typeof msg.offset === 'number' ? msg.offset : 0
    const lines = Array.isArray(msg.lines) ? msg.lines.map(parseRunsRow) : []
    for (let i = 0; i < lines.length; i++) {
      state.scrollbackCache.set(offset + i, lines[i]!)
    }
    if (state.scrollbackCache.size > MAX_SCROLLBACK_CACHE) {
      const keepMin = Math.max(0, offset - 500)
      const keepMax = offset + lines.length + 500
      for (const key of state.scrollbackCache.keys()) {
        if (key < keepMin || key > keepMax) state.scrollbackCache.delete(key)
      }
    }
    if (typeof msg.total_rows === 'number' && msg.total_rows > state.viewportRows.length) {
      state.scrollbackRowCount = Math.max(0, msg.total_rows - state.viewportRows.length)
    }
    return { changed: true, fullRedraw: true, dirtyRows: [] }
  }
  if (type === 'meta') {
    const { cursorMoved, prevCursorY } = applySessionMeta(state, msg.session as Record<string, any> | undefined)
    return { changed: true, fullRedraw: !cursorMoved, dirtyRows: cursorMoved ? [prevCursorY, state.cursorY] : [] }
  }
  return { changed: false, fullRedraw: false, dirtyRows: [] }
}

export function applyRunsFrame(state: TerminalFrameState, msg: Record<string, any>): boolean {
  return applyRunsFrameDetailed(state, msg).changed
}

export function runCellWidth(run: ParsedRun): number {
  const cpCount = Array.from(run.text).length
  return (run.flags & FLAG_WIDE) ? Math.max(2, cpCount * 2) : cpCount
}

export function rowPlainText(row: ParsedRow | undefined): string {
  if (!row) return ''
  let out = ''
  for (const r of row.runs) out += r.text
  return out
}

export function normalizeSelection(sel: SelectionRange): SelectionRange {
  if (sel.startRow > sel.endRow || (sel.startRow === sel.endRow && sel.startCol > sel.endCol)) {
    return { startRow: sel.endRow, startCol: sel.endCol, endRow: sel.startRow, endCol: sel.startCol }
  }
  return sel
}

export function extractSelectedText(rows: Array<ParsedRow | undefined>, sel: SelectionRange): string {
  const norm = normalizeSelection(sel)
  const parts: string[] = []
  for (let r = norm.startRow; r <= norm.endRow; r++) {
    const row = rows[r]
    const plain = rowPlainText(row)
    const from = r === norm.startRow ? norm.startCol : 0
    const to = r === norm.endRow ? norm.endCol : plain.length
    const slice = plain.slice(Math.max(0, from), Math.max(0, to)).replace(/\s+$/, '')
    parts.push(slice)
    if (r < norm.endRow && !row?.wrapped) parts.push('\n')
  }
  return parts.join('')
}

function resolveColor(color: number | string | null | undefined, palette: DenTerminalPalette, fallback: string): string {
  if (color === undefined || color === null) return fallback
  if (typeof color === 'string') return color.startsWith('#') ? color : fallback
  if (color >= 0 && color < palette.ansi.length) return palette.ansi[color]!
  if (color >= 16 && color <= 231) {
    const idx = color - 16
    const r = Math.floor(idx / 36)
    const g = Math.floor((idx % 36) / 6)
    const b = idx % 6
    const v = (n: number) => n === 0 ? 0 : 55 + n * 40
    return `rgb(${v(r)},${v(g)},${v(b)})`
  }
  if (color >= 232 && color <= 255) {
    const g = 8 + (color - 232) * 10
    return `rgb(${g},${g},${g})`
  }
  return fallback
}

function parsePaletteAttr(raw: string | null): DenTerminalPalette {
  if (!raw) return DEFAULT_PALETTE
  try {
    const p = JSON.parse(raw) as Partial<DenTerminalPalette>
    if (p && typeof p.background === 'string' && Array.isArray(p.ansi) && p.ansi.length >= 8) {
      return {
        background: p.background,
        foreground: p.foreground || DEFAULT_PALETTE.foreground,
        cursor: p.cursor || DEFAULT_PALETTE.cursor,
        selectionBackground: p.selectionBackground || DEFAULT_PALETTE.selectionBackground,
        selectionForeground: p.selectionForeground || DEFAULT_PALETTE.selectionForeground,
        ansi: p.ansi,
      }
    }
  }
  catch {}
  return DEFAULT_PALETTE
}

/** Draw crisp pixel-aligned vector light, heavy, double-line box-drawing & block-element glyphs (`U+2500..U+259F`). */
function drawBoxOrBlockGlyph(ctx: CanvasRenderingContext2D, ch: string, x: number, y: number, w: number, h: number, fg: string): boolean {
  const code = ch.charCodeAt(0)
  if (code < 0x2500 || code > 0x259F) return false
  const mx = Math.round(x + w / 2) + 0.5
  const my = Math.round(y + h / 2) + 0.5
  const d = 1.5
  ctx.save()
  ctx.strokeStyle = fg
  ctx.fillStyle = fg
  ctx.lineWidth = (code === 0x2501 || code === 0x2503 || code === 0x250F || code === 0x2513 || code === 0x2517 || code === 0x251B || code === 0x2523 || code === 0x252B || code === 0x2533 || code === 0x253B || code === 0x254B) ? 2.2 : 1.25
  ctx.lineCap = 'square'

  const line = (x1: number, y1: number, x2: number, y2: number) => {
    ctx.beginPath()
    ctx.moveTo(x1, y1)
    ctx.lineTo(x2, y2)
    ctx.stroke()
  }

  // Fractional lower blocks U+2581..U+2588 (1/8..8/8 height — btop/sparklines)
  if (code >= 0x2581 && code <= 0x2588) {
    const frac = (code - 0x2580) / 8
    const bh = h * frac
    ctx.fillRect(x, y + (h - bh), w, bh)
    ctx.restore()
    return true
  }
  // Fractional left blocks U+2589..U+258F (7/8..1/8 width — progress meters)
  if (code >= 0x2589 && code <= 0x258F) {
    const frac = (0x2590 - code) / 8
    ctx.fillRect(x, y, w * frac, h)
    ctx.restore()
    return true
  }

  switch (code) {
    case 0x2500: case 0x2501: line(x, my, x + w, my); break
    case 0x2502: case 0x2503: line(mx, y, mx, y + h); break
    case 0x250C: case 0x250F: case 0x256D: line(mx, my, x + w, my); line(mx, my, mx, y + h); break
    case 0x2510: case 0x2513: case 0x256E: line(x, my, mx, my); line(mx, my, mx, y + h); break
    case 0x2514: case 0x2517: case 0x2570: line(mx, my, x + w, my); line(mx, y, mx, my); break
    case 0x2518: case 0x251B: case 0x256F: line(x, my, mx, my); line(mx, y, mx, my); break
    case 0x251C: case 0x2523: line(mx, y, mx, y + h); line(mx, my, x + w, my); break
    case 0x2524: case 0x252B: line(mx, y, mx, y + h); line(x, my, mx, my); break
    case 0x252C: case 0x2533: line(x, my, x + w, my); line(mx, my, mx, y + h); break
    case 0x2534: case 0x253B: line(x, my, x + w, my); line(mx, y, mx, my); break
    case 0x253C: case 0x254B: line(x, my, x + w, my); line(mx, y, mx, y + h); break
    // Double-line box drawing (═ ║ ╔ ╗ ╚ ╝ ╠ ╣ ╦ ╩ ╬)
    case 0x2550: line(x, my - d, x + w, my - d); line(x, my + d, x + w, my + d); break
    case 0x2551: line(mx - d, y, mx - d, y + h); line(mx + d, y, mx + d, y + h); break
    case 0x2554: line(mx - d, my - d, x + w, my - d); line(mx + d, my + d, x + w, my + d); line(mx - d, my - d, mx - d, y + h); line(mx + d, my + d, mx + d, y + h); break
    case 0x2557: line(x, my - d, mx + d, my - d); line(x, my + d, mx - d, my + d); line(mx + d, my - d, mx + d, y + h); line(mx - d, my + d, mx - d, y + h); break
    case 0x255A: line(mx - d, y, mx - d, my + d); line(mx + d, y, mx + d, my - d); line(mx - d, my + d, x + w, my + d); line(mx + d, my - d, x + w, my - d); break
    case 0x255D: line(mx + d, y, mx + d, my + d); line(mx - d, y, mx - d, my - d); line(x, my + d, mx + d, my + d); line(x, my - d, mx - d, my - d); break
    case 0x2560: line(mx - d, y, mx - d, y + h); line(mx + d, y, mx + d, my - d); line(mx + d, my + d, mx + d, y + h); line(mx + d, my - d, x + w, my - d); line(mx + d, my + d, x + w, my + d); break
    case 0x2563: line(mx + d, y, mx + d, y + h); line(mx - d, y, mx - d, my - d); line(mx - d, my + d, mx - d, y + h); line(x, my - d, mx - d, my - d); line(x, my + d, mx - d, my + d); break
    case 0x2566: line(x, my - d, x + w, my - d); line(x, my + d, mx - d, my + d); line(mx + d, my + d, x + w, my + d); line(mx - d, my + d, mx - d, y + h); line(mx + d, my + d, mx + d, y + h); break
    case 0x2569: line(x, my + d, x + w, my + d); line(x, my - d, mx - d, my - d); line(mx + d, my - d, x + w, my - d); line(mx - d, y, mx - d, my - d); line(mx + d, y, mx + d, my - d); break
    case 0x256C: line(x, my - d, mx - d, my - d); line(mx + d, my - d, x + w, my - d); line(x, my + d, mx - d, my + d); line(mx + d, my + d, x + w, my + d); line(mx - d, y, mx - d, my - d); line(mx + d, y, mx + d, my - d); line(mx - d, my + d, mx - d, y + h); line(mx + d, my + d, mx + d, y + h); break
    case 0x2580: ctx.fillRect(x, y, w, h / 2); break
    case 0x2590: ctx.fillRect(x + w / 2, y, w / 2, h); break
    case 0x2591: ctx.globalAlpha = 0.25; ctx.fillRect(x, y, w, h); break
    case 0x2592: ctx.globalAlpha = 0.5; ctx.fillRect(x, y, w, h); break
    case 0x2593: ctx.globalAlpha = 0.75; ctx.fillRect(x, y, w, h); break
    default:
      ctx.restore()
      return false
  }
  ctx.restore()
  return true
}

class WebTerminalInstance {
  private host: HTMLElement
  private canvas: HTMLCanvasElement
  private imeInput: HTMLTextAreaElement
  private composing = false
  private ctx: CanvasRenderingContext2D
  private ws: WebSocket | null = null
  private ro: ResizeObserver | null = null
  private mo: MutationObserver | null = null
  private rafId: number | null = null
  private blinkTimer: ReturnType<typeof setInterval> | null = null
  private cursorBlinkOn = true
  private focused = false

  private endpoint = ''
  private sessionId = ''
  private hostId = 'local'
  private fontSize = 13
  private fontFamily = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace'
  private optionAsMeta: 'left' | 'both' | 'none' = 'left'
  private searchQuery = ''
  private activeMatchLine = 0
  private lastScrollToBottomNonce = 0
  private palette: DenTerminalPalette = DEFAULT_PALETTE

  private state: TerminalFrameState = createInitialTerminalFrameState()
  private dirtyRows = new Set<number>()
  private needsFullRedraw = true
  private scrollbackFetching = new Set<number>()
  private selection: SelectionRange | null = null
  private selecting = false
  private hoveredLink: string | null = null

  private cellW = 8
  private cellH = 18
  private padX = 12
  private padY = 8
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private reconnectAttempt = 0
  private connectionState: 'connecting' | 'open' | 'reconnecting' = 'connecting'
  private isActivePane = false
  private onWindowMouseUp: (e: MouseEvent) => void
  private disposed = false

  constructor(host: HTMLElement) {
    this.host = host
    this.canvas = document.createElement('canvas')
    this.canvas.style.cssText = 'display:block;width:100%;height:100%;cursor:text;outline:none;'
    this.canvas.tabIndex = 0
    this.imeInput = document.createElement('textarea')
    this.imeInput.setAttribute('aria-hidden', 'true')
    this.imeInput.setAttribute('autocomplete', 'off')
    this.imeInput.setAttribute('autocorrect', 'off')
    this.imeInput.setAttribute('autocapitalize', 'off')
    this.imeInput.setAttribute('spellcheck', 'false')
    this.imeInput.tabIndex = -1
    this.imeInput.style.cssText = 'position:absolute;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none;border:0;padding:0;margin:0;resize:none;'
    this.host.innerHTML = ''
    this.host.appendChild(this.canvas)
    this.host.appendChild(this.imeInput)
    const ctx = this.canvas.getContext('2d', { alpha: false })
    if (!ctx) throw new Error('2D canvas unavailable')
    this.ctx = ctx

    this.onWindowMouseUp = (e: MouseEvent) => {
      if (this.state.mouseTracking && !e.shiftKey && e.target === this.canvas) {
        const { row, col } = this.cellFromMouseEvent(e)
        this.sendJson({ op: 'mouse', action: 'release', button: e.button, col: col + 1, row: row + 1 })
      }
      if (this.selecting) {
        this.selecting = false
        if (this.selection && this.selection.startRow === this.selection.endRow && this.selection.startCol === this.selection.endCol) {
          this.selection = null
          this.markFullRedraw()
        }
      }
    }

    this.readAttrs()
    this.measureCell()
    this.bindEvents()
    this.connect()
    this.markFullRedraw()
    if (this.isActivePane) this.canvas.focus()

    this.blinkTimer = setInterval(() => {
      if (this.focused && this.state.cursorVisible && this.state.cursorBlink && this.state.scrollOffsetRows === 0) {
        this.cursorBlinkOn = !this.cursorBlinkOn
        this.markRowsDirty([this.state.cursorY])
      }
    }, 530)
  }

  private emitScrollState(): void {
    this.host.dispatchEvent(new CustomEvent('den:scroll-state', {
      bubbles: true,
      detail: {
        scrolledUp: this.state.scrollOffsetRows > 0,
        offsetRows: this.state.scrollOffsetRows,
        totalScrollback: this.state.scrollbackRowCount,
      },
    }))
  }

  private scrollToAbsoluteLine(absLine: number): void {
    const s = this.state
    const total = s.scrollbackRowCount + s.rows
    if (absLine < 0 || absLine >= total) return
    const targetTop = Math.max(0, Math.min(s.scrollbackRowCount, absLine - Math.floor(s.rows / 3)))
    const nextOffset = Math.max(0, s.scrollbackRowCount - targetTop)
    if (nextOffset !== s.scrollOffsetRows) {
      s.scrollOffsetRows = nextOffset
      this.emitScrollState()
    }
    this.markFullRedraw()
  }

  private readAttrs(): boolean {
    const nextEndpoint = this.host.getAttribute('data-endpoint') || ''
    const nextSessionId = this.host.getAttribute('data-session-id') || ''
    const nextHostId = this.host.getAttribute('data-host-id') || 'local'
    const nextFontSize = Math.max(9, Math.min(32, Number(this.host.getAttribute('data-font-size')) || 13))
    const nextFontFamily = this.host.getAttribute('data-font-family') || this.fontFamily
    const nextOpt = (this.host.getAttribute('data-option-as-meta') || 'left') as 'left' | 'both' | 'none'
    const nextSearch = this.host.getAttribute('data-search-query') || ''
    const nextMatchLine = Number(this.host.getAttribute('data-active-match-line') || 0) || 0
    const nextScrollBottom = Number(this.host.getAttribute('data-scroll-to-bottom') || 0) || 0
    const nextPalette = parsePaletteAttr(this.host.getAttribute('data-palette'))
    const nextActive = this.host.getAttribute('data-active') === '1'

    const endpointChanged = nextEndpoint !== this.endpoint || nextSessionId !== this.sessionId || nextHostId !== this.hostId
    const fontChanged = nextFontSize !== this.fontSize || nextFontFamily !== this.fontFamily
    const becameActive = nextActive && !this.isActivePane
    const matchChanged = nextMatchLine !== this.activeMatchLine && nextMatchLine > 0

    this.endpoint = nextEndpoint
    this.sessionId = nextSessionId
    this.hostId = nextHostId
    this.fontSize = nextFontSize
    this.fontFamily = nextFontFamily
    this.optionAsMeta = nextOpt
    this.searchQuery = nextSearch
    this.activeMatchLine = nextMatchLine
    this.palette = nextPalette
    this.isActivePane = nextActive

    if (nextScrollBottom > this.lastScrollToBottomNonce) {
      this.lastScrollToBottomNonce = nextScrollBottom
      if (this.state.scrollOffsetRows !== 0) {
        this.state.scrollOffsetRows = 0
        this.emitScrollState()
      }
      this.markFullRedraw()
    }
    if (matchChanged) this.scrollToAbsoluteLine(nextMatchLine - 1)
    if (fontChanged) this.measureCell()
    if (becameActive) this.canvas.focus()
    return endpointChanged
  }

  private measureCell(): void {
    this.ctx.font = `${this.fontSize}px ${this.fontFamily}`
    const m = this.ctx.measureText('MMMMMMMMMM')
    this.cellW = Math.max(5, Math.ceil((m.width / 10) * 10) / 10)
    this.cellH = Math.max(12, Math.ceil(this.fontSize * 1.42))
    this.fitToHost()
  }

  private fitToHost(): void {
    const rect = this.host.getBoundingClientRect()
    if (rect.width < 16 || rect.height < 16) return
    const dpr = Math.max(1, window.devicePixelRatio || 1)
    const targetW = Math.round(rect.width * dpr)
    const targetH = Math.round(rect.height * dpr)
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW
      this.canvas.height = targetH
    }
    const nextCols = Math.max(20, Math.floor((rect.width - this.padX * 2) / this.cellW))
    const nextRows = Math.max(5, Math.floor((rect.height - this.padY * 2) / this.cellH))
    if (nextCols !== this.state.cols || nextRows !== this.state.rows) {
      this.state.cols = nextCols
      this.state.rows = nextRows
      this.sendJson({ op: 'resize', id: this.sessionId, hostId: this.hostId, cols: nextCols, rows: nextRows })
    }
    this.markFullRedraw()
  }

  private connect(): void {
    if (this.disposed) return
    if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null }
    if (this.ws) { try { this.ws.close() } catch {}; this.ws = null }
    this.state = createInitialTerminalFrameState()
    this.scrollbackFetching.clear()
    this.selection = null
    this.emitScrollState()
    if (!this.endpoint || !this.sessionId) {
      this.markFullRedraw()
      return
    }
    try {
      this.connectionState = this.reconnectAttempt > 0 ? 'reconnecting' : 'connecting'
      const ws = new WebSocket(this.endpoint)
      this.ws = ws
      ws.onopen = () => {
        this.reconnectAttempt = 0
        this.connectionState = 'open'
        ws.send(JSON.stringify({
          op: 'attach',
          id: this.sessionId,
          hostId: this.hostId,
          format: 'runs',
          diff: true,
          cols: this.state.cols,
          rows: this.state.rows,
          resize: true,
          ...(this.state.lastSeq > 0 ? { since_seq: this.state.lastSeq } : {}),
        }))
        this.markFullRedraw()
      }
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as Record<string, any>
          if (msg.type === 'scrollback' && typeof msg.offset === 'number') {
            this.scrollbackFetching.delete(msg.offset)
          }
          const applied = applyRunsFrameDetailed(this.state, msg)
          if (applied.changed) {
            this.cursorBlinkOn = true
            if (applied.fullRedraw) this.markFullRedraw()
            else this.markRowsDirty(applied.dirtyRows)
          }
        }
        catch {}
      }
      ws.onclose = () => {
        if (!this.disposed && this.ws === ws) {
          this.ws = null
          this.connectionState = 'reconnecting'
          const delay = Math.min(8000, 400 * 2 ** Math.min(this.reconnectAttempt, 4))
          this.reconnectAttempt += 1
          this.markFullRedraw()
          this.reconnectTimer = setTimeout(() => this.connect(), delay)
        }
      }
    }
    catch {}
  }

  private rowAtDisplayIndex(displayIdx: number): ParsedRow | undefined {
    const s = this.state
    if (s.scrollOffsetRows === 0) return s.viewportRows[displayIdx]
    const absRow = s.scrollbackRowCount - s.scrollOffsetRows + displayIdx
    if (absRow >= s.scrollbackRowCount) return s.viewportRows[absRow - s.scrollbackRowCount]
    if (absRow < 0) return undefined
    const cached = s.scrollbackCache.get(absRow)
    if (cached) return cached
    const chunkStart = Math.floor(absRow / SCROLLBACK_CHUNK) * SCROLLBACK_CHUNK
    if (!this.scrollbackFetching.has(chunkStart) && this.sessionId) {
      this.scrollbackFetching.add(chunkStart)
      this.sendJson({ op: 'scrollback', id: this.sessionId, hostId: this.hostId, offset: chunkStart, limit: SCROLLBACK_CHUNK })
    }
    return undefined
  }

  private sendJson(payload: Record<string, unknown>): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload))
    }
  }

  private cellFromMouseEvent(e: MouseEvent): { row: number, col: number } {
    const rect = this.canvas.getBoundingClientRect()
    const col = Math.max(0, Math.min(this.state.cols - 1, Math.floor((e.clientX - rect.left - this.padX) / this.cellW)))
    const row = Math.max(0, Math.min(this.state.rows - 1, Math.floor((e.clientY - rect.top - this.padY) / this.cellH)))
    return { row, col }
  }

  private hitTestHyperlink(e: MouseEvent): string | null {
    const { row, col } = this.cellFromMouseEvent(e)
    const line = this.rowAtDisplayIndex(row)
    if (!line) return null
    let x = 0
    for (const run of line.runs) {
      const end = x + runCellWidth(run)
      if (col >= x && col < end && run.url) return run.url
      x = end
    }
    return findUrlAtColumn(rowPlainText(line), col)
  }

  private bindEvents(): void {
    this.ro = new ResizeObserver(() => this.fitToHost())
    this.ro.observe(this.host)

    this.mo = new MutationObserver(() => {
      const changed = this.readAttrs()
      if (changed) this.connect()
      else this.markFullRedraw()
    })
    this.mo.observe(this.host, { attributes: true })

    this.canvas.addEventListener('focus', () => {
      this.focused = true
      this.cursorBlinkOn = true
      this.sendJson({ op: 'focus', focused: true })
      this.imeInput.focus({ preventScroll: true })
      this.markRowsDirty([this.state.cursorY])
    })
    this.imeInput.addEventListener('focus', () => {
      if (!this.focused) {
        this.focused = true
        this.cursorBlinkOn = true
        this.sendJson({ op: 'focus', focused: true })
        this.markRowsDirty([this.state.cursorY])
      }
    })
    this.imeInput.addEventListener('blur', () => {
      if (document.activeElement !== this.canvas) {
        this.focused = false
        this.composing = false
        this.sendJson({ op: 'focus', focused: false })
        this.markRowsDirty([this.state.cursorY])
      }
    })
    this.imeInput.addEventListener('compositionstart', () => { this.composing = true })
    this.imeInput.addEventListener('compositionend', (e) => {
      this.composing = false
      const text = e.data || this.imeInput.value
      this.imeInput.value = ''
      if (text) this.sendJson({ op: 'input', text })
    })
    this.imeInput.addEventListener('input', () => {
      if (this.composing) return
      const text = this.imeInput.value
      this.imeInput.value = ''
      if (text) this.sendJson({ op: 'input', text })
    })
    this.imeInput.addEventListener('keydown', (e) => {
      if (this.composing || e.isComposing || e.key === 'Process') return
      this.handleKeyDown(e)
    })
    this.imeInput.addEventListener('paste', (e) => {
      const text = e.clipboardData?.getData('text/plain')
      if (!text) return
      e.preventDefault()
      this.imeInput.value = ''
      if (text.includes('\n')) {
        this.host.dispatchEvent(new CustomEvent('den:multiline-paste', { bubbles: true, detail: { text, sessionId: this.sessionId, hostId: this.hostId } }))
        return
      }
      this.sendJson({ op: 'input', text, paste: true })
    })
    this.canvas.addEventListener('blur', () => {
      if (document.activeElement !== this.imeInput) {
        this.focused = false
        this.sendJson({ op: 'focus', focused: false })
        this.markRowsDirty([this.state.cursorY])
      }
    })

    this.canvas.addEventListener('mousedown', (e) => {
      this.canvas.focus()
      const { row, col } = this.cellFromMouseEvent(e)
      if ((e.metaKey || e.ctrlKey) && e.button === 0) {
        const uri = this.hitTestHyperlink(e)
        if (uri) {
          e.preventDefault()
          window.open(uri, '_blank', 'noopener,noreferrer')
          return
        }
      }
      if (this.state.mouseTracking && !e.shiftKey) {
        this.sendJson({ op: 'mouse', action: 'press', button: e.button, col: col + 1, row: row + 1 })
        return
      }
      if (e.detail === 2) {
        const plain = rowPlainText(this.rowAtDisplayIndex(row))
        let start = col
        let end = col
        while (start > 0 && /\S/.test(plain[start - 1] || '')) start -= 1
        while (end < plain.length && /\S/.test(plain[end] || '')) end += 1
        this.selection = { startRow: row, startCol: start, endRow: row, endCol: end }
        this.selecting = false
        this.markFullRedraw()
        return
      }
      if (e.detail >= 3) {
        this.selection = { startRow: row, startCol: 0, endRow: row, endCol: this.state.cols }
        this.selecting = false
        this.markFullRedraw()
        return
      }
      this.selecting = true
      this.selection = { startRow: row, startCol: col, endRow: row, endCol: col }
      this.markFullRedraw()
    })

    this.canvas.addEventListener('mousemove', (e) => {
      if (this.selecting && this.selection) {
        const { row, col } = this.cellFromMouseEvent(e)
        this.selection = { ...this.selection, endRow: row, endCol: col }
        this.markFullRedraw()
        return
      }
      const link = (e.metaKey || e.ctrlKey) ? this.hitTestHyperlink(e) : null
      if (link !== this.hoveredLink) {
        this.hoveredLink = link
        this.canvas.style.cursor = link ? 'pointer' : 'text'
      }
    })

    window.addEventListener('mouseup', this.onWindowMouseUp)
    this.canvas.addEventListener('keydown', (e) => this.handleKeyDown(e))
    this.canvas.addEventListener('paste', (e) => {
      const text = e.clipboardData?.getData('text/plain')
      if (!text) return
      e.preventDefault()
      if (text.includes('\n')) {
        this.host.dispatchEvent(new CustomEvent('den:multiline-paste', { bubbles: true, detail: { text, sessionId: this.sessionId, hostId: this.hostId } }))
        return
      }
      this.sendJson({ op: 'input', text, paste: true })
    })
    this.canvas.addEventListener('wheel', (e) => {
      e.preventDefault()
      const { row, col } = this.cellFromMouseEvent(e)
      if (this.state.mouseTracking || this.state.altScreen) {
        this.sendJson({ op: 'mouse', action: e.deltaY < 0 ? 'wheel_up' : 'wheel_down', button: 0, col: col + 1, row: row + 1 })
        return
      }
      const linesDelta = Math.sign(e.deltaY) * 3
      const next = Math.max(0, Math.min(this.state.scrollbackRowCount, this.state.scrollOffsetRows - linesDelta))
      if (next !== this.state.scrollOffsetRows) {
        this.state.scrollOffsetRows = next
        this.selection = null
        this.emitScrollState()
        this.markFullRedraw()
      }
    }, { passive: false })

    this.canvas.addEventListener('dragover', (e) => { e.preventDefault() })
    this.canvas.addEventListener('drop', async (e) => {
      e.preventDefault()
      const files = Array.from(e.dataTransfer?.files ?? [])
      if (!files.length) return
      const MAX_UPLOAD_BYTES = 16 * 1024 * 1024
      for (const file of files) {
        if (file.size > MAX_UPLOAD_BYTES) continue
        const buf = await file.arrayBuffer()
        const bytes = new Uint8Array(buf)
        const chunks: string[] = []
        const CHUNK = 0x8000
        for (let i = 0; i < bytes.length; i += CHUNK) {
          chunks.push(String.fromCharCode(...bytes.subarray(i, i + CHUNK)))
        }
        const res = await fetch('/api/upload', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ hostId: this.hostId, filename: file.name, base64: btoa(chunks.join('')) }),
        })
        if (res.ok) {
          const data = await res.json() as { shellText?: string }
          if (data.shellText) this.sendJson({ op: 'input', text: data.shellText })
        }
      }
    })
  }

  private copySelection(): boolean {
    if (!this.selection) return false
    const visible: Array<ParsedRow | undefined> = []
    for (let r = 0; r < this.state.rows; r++) visible.push(this.rowAtDisplayIndex(r))
    const text = extractSelectedText(visible, this.selection)
    if (!text) return false
    void navigator.clipboard?.writeText?.(text).catch(() => {})
    return true
  }

  private handleKeyDown(e: KeyboardEvent): void {
    const k = e.key.toLowerCase()
    if (e.metaKey && k === 'c' && this.selection) {
      e.preventDefault()
      this.copySelection()
      return
    }
    if (e.metaKey && k === 'a') {
      e.preventDefault()
      this.selection = { startRow: 0, startCol: 0, endRow: this.state.rows - 1, endCol: this.state.cols }
      this.markFullRedraw()
      return
    }
    // macOS terminal muscle memory: Cmd+Left/Right (line start/end), Cmd+Backspace (kill line)
    if (e.metaKey && !e.altKey && !e.shiftKey) {
      if (e.key === 'ArrowLeft') { e.preventDefault(); this.sendJson({ op: 'input', text: '\x01' }); return }
      if (e.key === 'ArrowRight') { e.preventDefault(); this.sendJson({ op: 'input', text: '\x05' }); return }
      if (e.key === 'Backspace') { e.preventDefault(); this.sendJson({ op: 'input', text: '\x15' }); return }
    }
    if (e.metaKey && ['k', 't', 'd', 'w', 'n', 'f', '.', ',', '/', '?', 'i', 'c', 'v', 's', 'r', '1', '2', '3', '4', '5', '6', '7', '8', '9', '[', ']', '+', '-', '=', '0'].includes(k)) {
      return
    }
    if (e.metaKey && e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      return
    }
    e.preventDefault()
    if (this.state.scrollOffsetRows !== 0) {
      this.state.scrollOffsetRows = 0
      this.emitScrollState()
      this.markFullRedraw()
    }
    if (this.selection) {
      this.selection = null
      this.markFullRedraw()
    }

    // macOS Option+Left/Right word jump & Option+Backspace kill word
    if (e.altKey && !e.ctrlKey && !e.metaKey) {
      if (e.key === 'ArrowLeft') { this.sendJson({ op: 'input', text: '\x1Bb' }); return }
      if (e.key === 'ArrowRight') { this.sendJson({ op: 'input', text: '\x1Bf' }); return }
      if (e.key === 'Backspace') { this.sendJson({ op: 'input', text: '\x17' }); return }
    }
    if (e.shiftKey && e.key === 'Tab') {
      this.sendJson({ op: 'input', text: '\x1B[Z' })
      return
    }
    if (FUNCTION_KEY_SEQS[e.key]) {
      this.sendJson({ op: 'input', text: FUNCTION_KEY_SEQS[e.key] })
      return
    }

    const named: Record<string, string> = {
      Enter: 'enter',
      Backspace: 'backspace',
      Tab: 'tab',
      Escape: 'escape',
      ArrowUp: 'up',
      ArrowDown: 'down',
      ArrowLeft: 'left',
      ArrowRight: 'right',
      Home: 'home',
      End: 'end',
      PageUp: 'pageup',
      PageDown: 'pagedown',
      Delete: 'delete',
    }
    if (named[e.key]) {
      this.sendJson({ op: 'key', key: named[e.key], ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey })
      return
    }
    if (e.ctrlKey && e.key.length === 1) {
      this.sendJson({ op: 'key', key: k, ctrl: true })
      return
    }
    if (e.altKey && this.optionAsMeta !== 'none' && e.key.length === 1) {
      this.sendJson({ op: 'input', text: `\x1B${e.key}` })
      return
    }
    if (e.key.length === 1 && !e.metaKey) {
      this.sendJson({ op: 'input', text: e.key })
    }
  }

  private markFullRedraw(): void {
    this.needsFullRedraw = true
    this.scheduleDraw()
  }

  private markRowsDirty(rows: number[]): void {
    for (const r of rows) {
      if (r >= 0) this.dirtyRows.add(r)
    }
    this.scheduleDraw()
  }

  private scheduleDraw(): void {
    if (this.rafId !== null || this.disposed) return
    this.rafId = requestAnimationFrame(() => {
      this.rafId = null
      this.draw()
    })
  }

  private drawSingleRow(
    ctx: CanvasRenderingContext2D,
    row: number,
    w: number,
    needle: string,
    normSel: SelectionRange | null,
  ): void {
    const s = this.state
    const y = this.padY + row * this.cellH
    ctx.fillStyle = this.palette.background
    ctx.fillRect(0, y, w, this.cellH)

    const line = this.rowAtDisplayIndex(row)
    if (!line) return

    if (normSel && row >= normSel.startRow && row <= normSel.endRow) {
      const sCol = row === normSel.startRow ? normSel.startCol : 0
      const eCol = row === normSel.endRow ? normSel.endCol : s.cols
      if (eCol > sCol) {
        ctx.fillStyle = this.palette.selectionBackground
        ctx.fillRect(this.padX + sCol * this.cellW, y, (eCol - sCol) * this.cellW, this.cellH)
      }
    }

    let col = 0
    let rowPlain = ''
    for (const run of line.runs) {
      const flags = run.flags
      const inverse = Boolean(flags & FLAG_INVERSE)
      const rawFg = resolveColor(run.fg, this.palette, this.palette.foreground)
      const rawBg = run.bg !== undefined && run.bg !== null ? resolveColor(run.bg, this.palette, this.palette.background) : null
      const fg = inverse ? (rawBg ?? this.palette.background) : rawFg
      const bg = inverse ? rawFg : rawBg
      const cells = runCellWidth(run)
      const runW = cells * this.cellW
      const x = this.padX + col * this.cellW

      if (bg) {
        ctx.fillStyle = bg
        ctx.fillRect(x, y, runW, this.cellH)
      }

      const weight = (flags & FLAG_BOLD) ? '600 ' : ''
      const italic = (flags & FLAG_ITALIC) ? 'italic ' : ''
      ctx.font = `${italic}${weight}${this.fontSize}px ${this.fontFamily}`
      ctx.globalAlpha = (flags & FLAG_DIM) ? 0.58 : 1
      ctx.fillStyle = fg

      let hasBox = false
      for (let i = 0; i < run.text.length; i++) {
        const code = run.text.charCodeAt(i)
        if (code >= 0x2500 && code <= 0x259F) { hasBox = true; break }
      }
      if (hasBox) {
        let cx = x
        for (const ch of Array.from(run.text)) {
          const cw = (flags & FLAG_WIDE) ? this.cellW * 2 : this.cellW
          if (!drawBoxOrBlockGlyph(ctx, ch, cx, y, cw, this.cellH, fg)) {
            ctx.fillText(ch, cx, y + 2)
          }
          cx += cw
        }
      }
      else {
        ctx.fillText(run.text, x, y + 2)
      }
      ctx.globalAlpha = 1

      if ((flags & FLAG_UNDERLINE) || run.url) {
        ctx.fillStyle = fg
        ctx.fillRect(x, y + this.cellH - 2, runW, 1)
      }
      if (flags & FLAG_STRIKE) {
        ctx.fillStyle = fg
        ctx.fillRect(x, y + Math.floor(this.cellH / 2), runW, 1)
      }
      rowPlain += run.text
      col += cells
    }

    if (needle) {
      const absRow = s.scrollbackRowCount - s.scrollOffsetRows + row + 1
      const isActiveLine = this.activeMatchLine > 0 && absRow === this.activeMatchLine
      const lower = rowPlain.toLowerCase()
      let pos = lower.indexOf(needle)
      while (pos >= 0) {
        ctx.fillStyle = isActiveLine ? 'rgba(242, 92, 25, 0.62)' : 'rgba(242, 92, 25, 0.28)'
        ctx.fillRect(this.padX + pos * this.cellW, y, needle.length * this.cellW, this.cellH)
        pos = lower.indexOf(needle, pos + needle.length)
      }
    }
  }

  private draw(): void {
    const dpr = Math.max(1, window.devicePixelRatio || 1)
    const w = this.canvas.width / dpr
    const h = this.canvas.height / dpr
    const ctx = this.ctx
    const s = this.state
    const full = this.needsFullRedraw || this.connectionState === 'reconnecting' || s.scrollOffsetRows > 0
    const dirty = this.dirtyRows
    this.needsFullRedraw = false
    this.dirtyRows = new Set<number>()

    ctx.save()
    ctx.scale(dpr, dpr)
    ctx.textBaseline = 'top'

    const needle = this.searchQuery.trim().toLowerCase()
    const normSel = this.selection ? normalizeSelection(this.selection) : null
    const visibleCount = Math.max(s.rows, s.viewportRows.length)

    if (full) {
      ctx.fillStyle = this.palette.background
      ctx.fillRect(0, 0, w, h)
      for (let row = 0; row < visibleCount; row++) {
        if (this.padY + row * this.cellH > h) break
        this.drawSingleRow(ctx, row, w, needle, normSel)
      }
    }
    else {
      for (const row of dirty) {
        if (row >= 0 && row < visibleCount && this.padY + row * this.cellH <= h) {
          this.drawSingleRow(ctx, row, w, needle, normSel)
        }
      }
    }

    if (s.scrollOffsetRows === 0 && s.cursorVisible && (this.cursorBlinkOn || !this.focused || !s.cursorBlink)) {
      const cx = this.padX + s.cursorX * this.cellW
      const cy = this.padY + s.cursorY * this.cellH
      this.imeInput.style.left = `${Math.round(cx)}px`
      this.imeInput.style.top = `${Math.round(cy)}px`
      ctx.fillStyle = this.palette.cursor
      ctx.strokeStyle = this.palette.cursor
      if (!this.focused) {
        ctx.lineWidth = 1.25
        ctx.strokeRect(cx + 0.5, cy + 0.5, this.cellW - 1, this.cellH - 1)
      }
      else if (s.cursorStyle === 'bar') {
        ctx.fillRect(cx, cy + 1, 2, this.cellH - 2)
      }
      else if (s.cursorStyle === 'underline') {
        ctx.fillRect(cx, cy + this.cellH - 2, this.cellW, 2)
      }
      else {
        ctx.globalAlpha = 0.72
        ctx.fillRect(cx, cy + 1, this.cellW, this.cellH - 2)
        ctx.globalAlpha = 1
      }
    }

    if (s.scrollbackRowCount > 0 && s.scrollOffsetRows > 0) {
      const total = s.scrollbackRowCount + s.rows
      const trackH = Math.max(24, h - 16)
      const thumbH = Math.max(24, Math.round((s.rows / total) * trackH))
      const ratio = 1 - s.scrollOffsetRows / s.scrollbackRowCount
      const thumbY = 8 + Math.round(ratio * (trackH - thumbH))
      ctx.fillStyle = 'rgba(255, 255, 255, 0.28)'
      ctx.beginPath()
      ctx.roundRect(w - 7, thumbY, 4, thumbH, 2)
      ctx.fill()
    }

    if (this.connectionState === 'reconnecting' && this.sessionId) {
      const label = 'Reconnecting to dend…'
      ctx.font = `500 11px -apple-system, BlinkMacSystemFont, sans-serif`
      const tw = ctx.measureText(label).width + 18
      ctx.fillStyle = 'rgba(242, 92, 25, 0.92)'
      ctx.beginPath()
      ctx.roundRect(w - tw - 12, 10, tw, 22, 6)
      ctx.fill()
      ctx.fillStyle = '#ffffff'
      ctx.fillText(label, w - tw - 3, 15)
    }

    ctx.restore()
  }

  public dispose(): void {
    this.disposed = true
    if (this.rafId !== null) cancelAnimationFrame(this.rafId)
    if (this.blinkTimer) clearInterval(this.blinkTimer)
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    window.removeEventListener('mouseup', this.onWindowMouseUp)
    this.ro?.disconnect()
    this.mo?.disconnect()
    try { this.ws?.close() } catch {}
    this.ws = null
  }
}

const instances = new WeakMap<HTMLElement, WebTerminalInstance>()

/** Hydrate all `<Terminal>` (`[data-stx-terminal="1"]`) nodes in the Web DOM and watch for newly mounted panes. */
export function mountWebTerminals(root: ParentNode = document): () => void {
  if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return () => {}

  const hydrate = (el: HTMLElement) => {
    if (instances.has(el)) return
    try {
      instances.set(el, new WebTerminalInstance(el))
    }
    catch {}
  }

  const scan = (node: ParentNode) => {
    node.querySelectorAll<HTMLElement>('[data-stx-terminal="1"]').forEach(hydrate)
  }

  scan(root)

  const observer = new MutationObserver((mutations) => {
    for (const m of mutations) {
      m.addedNodes.forEach((n) => {
        if (n instanceof HTMLElement) {
          if (n.matches('[data-stx-terminal="1"]')) hydrate(n)
          else scan(n)
        }
      })
      m.removedNodes.forEach((n) => {
        if (n instanceof HTMLElement) {
          const inst = instances.get(n)
          if (inst) { inst.dispose(); instances.delete(n) }
          n.querySelectorAll<HTMLElement>('[data-stx-terminal="1"]').forEach((child) => {
            const c = instances.get(child)
            if (c) { c.dispose(); instances.delete(child) }
          })
        }
      })
    }
  })

  observer.observe(root instanceof Document ? root.body : root, { childList: true, subtree: true })
  return () => observer.disconnect()
}

/**
 * Enable smooth 60/120 FPS mouse-drag split divider resizing for `[data-split-divider="1"]`
 * elements in browser environments, dispatching `den:split-resize` to `DenWorkspace`.
 */
export function mountSplitDividers(root: ParentNode = document): () => void {
  if (typeof document === 'undefined' || typeof window === 'undefined') return () => {}
  let dragging: { splitId: string, orientation: 'horizontal' | 'vertical', container: HTMLElement } | null = null

  const onMouseDown = (e: Event) => {
    const me = e as MouseEvent
    const target = (me.target as HTMLElement | null)?.closest?.('[data-split-divider="1"]') as HTMLElement | null
    if (!target) return
    const splitId = target.getAttribute('data-split-id') || ''
    const orientation = target.getAttribute('data-orientation') === 'horizontal' ? 'horizontal' : 'vertical'
    const container = target.parentElement
    if (!splitId || !container) return
    me.preventDefault()
    dragging = { splitId, orientation, container }
    document.body.style.cursor = orientation === 'horizontal' ? 'row-resize' : 'col-resize'
  }

  const onMouseMove = (me: MouseEvent) => {
    if (!dragging) return
    const rect = dragging.container.getBoundingClientRect()
    const raw = dragging.orientation === 'horizontal'
      ? (me.clientY - rect.top) / Math.max(1, rect.height)
      : (me.clientX - rect.left) / Math.max(1, rect.width)
    const ratio = Math.max(0.15, Math.min(0.85, raw))
    window.dispatchEvent(new CustomEvent('den:split-resize', { detail: { splitId: dragging.splitId, ratio } }))
  }

  const onMouseUp = () => {
    if (!dragging) return
    dragging = null
    document.body.style.cursor = ''
  }

  const targetNode = root instanceof Document ? root.body : root
  targetNode.addEventListener('mousedown', onMouseDown)
  window.addEventListener('mousemove', onMouseMove)
  window.addEventListener('mouseup', onMouseUp)

  return () => {
    targetNode.removeEventListener('mousedown', onMouseDown)
    window.removeEventListener('mousemove', onMouseMove)
    window.removeEventListener('mouseup', onMouseUp)
    document.body.style.cursor = ''
  }
}
