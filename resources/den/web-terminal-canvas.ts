/**
 * HiDPI Web `<canvas>` terminal renderer hydrating `<Terminal>` (`[data-stx-terminal="1"]`)
 * elements in browser environments. Uses the exact same direct WebSocket `format: "runs"`
 * + diff + lazy `scrollback` data plane as native `CraftMacTerminalView` and
 * `CraftNativeTerminalView`.
 */
import type { DenTerminalPalette } from './appearance'

interface RunSpan {
  t: string
  fg?: number | string
  bg?: number | string
  f?: number
  u?: string
}

interface RunsLine {
  y?: number
  r: RunSpan[]
  w?: boolean
}

const FLAG_BOLD = 1
const FLAG_ITALIC = 2
const FLAG_UNDERLINE = 4
const FLAG_STRIKE = 8
const FLAG_DIM = 16
const FLAG_INVERSE = 32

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

function resolveColor(color: number | string | undefined, palette: DenTerminalPalette, fallback: string): string {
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

class WebTerminalInstance {
  private host: HTMLElement
  private canvas: HTMLCanvasElement
  private ctx: CanvasRenderingContext2D
  private ws: WebSocket | null = null
  private ro: ResizeObserver | null = null
  private mo: MutationObserver | null = null
  private rafId: number | null = null
  private blinkTimer: ReturnType<typeof setInterval> | null = null
  private cursorVisible = true
  private focused = false

  private endpoint = ''
  private sessionId = ''
  private hostId = 'local'
  private fontSize = 13
  private fontFamily = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace'
  private optionAsMeta: 'left' | 'both' | 'none' = 'left'
  private searchQuery = ''
  private palette: DenTerminalPalette = DEFAULT_PALETTE

  private cols = 80
  private rows = 24
  private cellW = 8
  private cellH = 18
  private lines: RunsLine[] = []
  private scrollbackLines: RunsLine[] = []
  private scrollOffset = 0
  private cursorX = 0
  private cursorY = 0
  private cursorShown = true
  private cursorStyle: 'block' | 'bar' | 'underline' = 'block'
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private disposed = false

  constructor(host: HTMLElement) {
    this.host = host
    this.canvas = document.createElement('canvas')
    this.canvas.style.cssText = 'display:block;width:100%;height:100%;cursor:text;outline:none;'
    this.canvas.tabIndex = 0
    this.host.innerHTML = ''
    this.host.appendChild(this.canvas)
    const ctx = this.canvas.getContext('2d', { alpha: false })
    if (!ctx) throw new Error('2D canvas unavailable')
    this.ctx = ctx

    this.readAttrs()
    this.measureCell()
    this.bindEvents()
    this.connect()
    this.scheduleDraw()

    this.blinkTimer = setInterval(() => {
      if (this.focused && this.cursorShown) {
        this.cursorVisible = !this.cursorVisible
        this.scheduleDraw()
      }
    }, 530)
  }

  private readAttrs(): boolean {
    const nextEndpoint = this.host.getAttribute('data-endpoint') || ''
    const nextSessionId = this.host.getAttribute('data-session-id') || ''
    const nextHostId = this.host.getAttribute('data-host-id') || 'local'
    const nextFontSize = Math.max(9, Math.min(32, Number(this.host.getAttribute('data-font-size')) || 13))
    const nextFontFamily = this.host.getAttribute('data-font-family') || this.fontFamily
    const nextOpt = (this.host.getAttribute('data-option-as-meta') || 'left') as 'left' | 'both' | 'none'
    const nextSearch = this.host.getAttribute('data-search-query') || ''
    const nextPalette = parsePaletteAttr(this.host.getAttribute('data-palette'))

    const endpointChanged = nextEndpoint !== this.endpoint || nextSessionId !== this.sessionId || nextHostId !== this.hostId
    const fontChanged = nextFontSize !== this.fontSize || nextFontFamily !== this.fontFamily

    this.endpoint = nextEndpoint
    this.sessionId = nextSessionId
    this.hostId = nextHostId
    this.fontSize = nextFontSize
    this.fontFamily = nextFontFamily
    this.optionAsMeta = nextOpt
    this.searchQuery = nextSearch
    this.palette = nextPalette

    if (fontChanged) this.measureCell()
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
    const padX = 12
    const padY = 8
    const nextCols = Math.max(20, Math.floor((rect.width - padX * 2) / this.cellW))
    const nextRows = Math.max(5, Math.floor((rect.height - padY * 2) / this.cellH))
    if (nextCols !== this.cols || nextRows !== this.rows) {
      this.cols = nextCols
      this.rows = nextRows
      this.sendJson({ op: 'resize', cols: this.cols, rows: this.rows })
    }
    this.scheduleDraw()
  }

  private connect(): void {
    if (this.disposed) return
    if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null }
    if (this.ws) { try { this.ws.close() } catch {}; this.ws = null }
    if (!this.endpoint || !this.sessionId) {
      this.lines = []
      this.scheduleDraw()
      return
    }
    try {
      const ws = new WebSocket(this.endpoint)
      this.ws = ws
      ws.onopen = () => {
        ws.send(JSON.stringify({
          op: 'attach',
          id: this.sessionId,
          hostId: this.hostId,
          format: 'runs',
          diff: true,
          cols: this.cols,
          rows: this.rows,
          resize: true,
        }))
      }
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as Record<string, any>
          this.handleMessage(msg)
        }
        catch {}
      }
      ws.onclose = () => {
        if (!this.disposed && this.ws === ws) {
          this.ws = null
          this.reconnectTimer = setTimeout(() => this.connect(), 1200)
        }
      }
    }
    catch {}
  }

  private handleMessage(msg: Record<string, any>): void {
    if (msg.type === 'snapshot' || msg.type === 'runs' || msg.type === 'diff') {
      const isDiff = msg.diff === true || msg.type === 'diff'
      if (typeof msg.cols === 'number') this.cols = msg.cols
      if (typeof msg.rows === 'number') this.rows = msg.rows
      if (typeof msg.cursor_x === 'number') this.cursorX = msg.cursor_x
      if (typeof msg.cursor_y === 'number') this.cursorY = msg.cursor_y
      if (typeof msg.cursor_visible === 'boolean') this.cursorShown = msg.cursor_visible
      if (msg.cursor_style === 'bar' || msg.cursor_style === 'underline' || msg.cursor_style === 'block') {
        this.cursorStyle = msg.cursor_style
      }
      if (Array.isArray(msg.lines)) {
        if (!isDiff) {
          this.lines = msg.lines as RunsLine[]
        }
        else {
          for (const entry of msg.lines as RunsLine[]) {
            if (typeof entry.y === 'number' && entry.y >= 0) {
              while (this.lines.length <= entry.y) this.lines.push({ r: [] })
              this.lines[entry.y] = entry
            }
          }
        }
      }
      else if (typeof msg.content === 'string') {
        this.lines = msg.content.split('\n').map((t: string) => ({ r: [{ t }] }))
      }
      this.cursorVisible = true
      this.scheduleDraw()
    }
    else if (msg.type === 'scrollback' && Array.isArray(msg.lines)) {
      this.scrollbackLines = msg.lines as RunsLine[]
      this.scheduleDraw()
    }
  }

  private sendJson(payload: Record<string, unknown>): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload))
    }
  }

  private bindEvents(): void {
    this.ro = new ResizeObserver(() => this.fitToHost())
    this.ro.observe(this.host)

    this.mo = new MutationObserver(() => {
      const changed = this.readAttrs()
      if (changed) this.connect()
      else this.scheduleDraw()
    })
    this.mo.observe(this.host, { attributes: true })

    this.canvas.addEventListener('focus', () => {
      this.focused = true
      this.cursorVisible = true
      this.sendJson({ op: 'focus', focused: true })
      this.scheduleDraw()
    })
    this.canvas.addEventListener('blur', () => {
      this.focused = false
      this.sendJson({ op: 'focus', focused: false })
      this.scheduleDraw()
    })
    this.canvas.addEventListener('mousedown', (e) => {
      this.canvas.focus()
      if (e.metaKey || e.ctrlKey) {
        const uri = this.hitTestHyperlink(e)
        if (uri) {
          e.preventDefault()
          window.open(uri, '_blank', 'noopener,noreferrer')
        }
      }
    })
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
      const delta = Math.sign(e.deltaY) * 3
      const next = Math.max(0, this.scrollOffset - delta)
      if (next !== this.scrollOffset) {
        this.scrollOffset = next
        if (next > 0 && this.scrollbackLines.length < next + this.rows) {
          this.sendJson({ op: 'scrollback', id: this.sessionId, hostId: this.hostId, offset: 0, limit: next + this.rows + 60 })
        }
        this.scheduleDraw()
      }
    }, { passive: false })

    // Drag & drop files into terminal
    this.canvas.addEventListener('dragover', (e) => { e.preventDefault() })
    this.canvas.addEventListener('drop', async (e) => {
      e.preventDefault()
      const files = Array.from(e.dataTransfer?.files ?? [])
      if (!files.length) return
      for (const file of files) {
        const buf = await file.arrayBuffer()
        let binary = ''
        const bytes = new Uint8Array(buf)
        for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!)
        const res = await fetch('/api/upload', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ hostId: this.hostId, filename: file.name, base64: btoa(binary) }),
        })
        if (res.ok) {
          const data = await res.json() as { shellText?: string }
          if (data.shellText) this.sendJson({ op: 'input', text: data.shellText })
        }
      }
    })
  }

  private hitTestHyperlink(e: MouseEvent): string | null {
    const rect = this.canvas.getBoundingClientRect()
    const col = Math.floor((e.clientX - rect.left - 12) / this.cellW)
    const row = Math.floor((e.clientY - rect.top - 8) / this.cellH)
    const line = this.lines[row]
    if (!line) return null
    let x = 0
    for (const run of line.r) {
      const end = x + run.t.length
      if (col >= x && col < end && run.u) return run.u
      x = end
    }
    return null
  }

  private handleKeyDown(e: KeyboardEvent): void {
    // Allow app-level Command shortcuts (⌘K, ⌘T, ⌘D, ⌘., ⌘,, ⌘F, ⌘C, ⌘V) to bubble up
    if (e.metaKey && ['k', 't', 'd', 'w', 'n', 'f', '.', ',', 'c', 'v', '1', '2', '3', '4', '5', '6', '7', '8', '9', '[', ']', '+', '-', '0'].includes(e.key.toLowerCase())) {
      return
    }
    e.preventDefault()
    this.scrollOffset = 0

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
      this.sendJson({ op: 'key', key: e.key.toLowerCase(), ctrl: true })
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

  private scheduleDraw(): void {
    if (this.rafId !== null || this.disposed) return
    this.rafId = requestAnimationFrame(() => {
      this.rafId = null
      this.draw()
    })
  }

  private draw(): void {
    const dpr = Math.max(1, window.devicePixelRatio || 1)
    const w = this.canvas.width / dpr
    const h = this.canvas.height / dpr
    const ctx = this.ctx

    ctx.save()
    ctx.scale(dpr, dpr)
    ctx.fillStyle = this.palette.background
    ctx.fillRect(0, 0, w, h)

    const padX = 12
    const padY = 8
    const visibleLines = this.scrollOffset > 0
      ? [...this.scrollbackLines.slice(-this.scrollOffset), ...this.lines].slice(0, this.rows)
      : this.lines
    const needle = this.searchQuery.trim().toLowerCase()

    ctx.textBaseline = 'top'
    for (let row = 0; row < visibleLines.length; row++) {
      const line = visibleLines[row]
      if (!line) continue
      const y = padY + row * this.cellH
      let col = 0
      let rowPlain = ''
      for (const run of line.r) {
        const flags = run.f ?? 0
        const inverse = Boolean(flags & FLAG_INVERSE)
        const rawFg = resolveColor(run.fg, this.palette, this.palette.foreground)
        const rawBg = run.bg !== undefined ? resolveColor(run.bg, this.palette, this.palette.background) : null
        const fg = inverse ? (rawBg ?? this.palette.background) : rawFg
        const bg = inverse ? rawFg : rawBg
        const runW = run.t.length * this.cellW
        const x = padX + col * this.cellW

        if (bg) {
          ctx.fillStyle = bg
          ctx.fillRect(x, y, runW, this.cellH)
        }
        const weight = (flags & FLAG_BOLD) ? '600 ' : ''
        const italic = (flags & FLAG_ITALIC) ? 'italic ' : ''
        ctx.font = `${italic}${weight}${this.fontSize}px ${this.fontFamily}`
        ctx.globalAlpha = (flags & FLAG_DIM) ? 0.58 : 1
        ctx.fillStyle = fg
        ctx.fillText(run.t, x, y + 2)
        ctx.globalAlpha = 1

        if ((flags & FLAG_UNDERLINE) || run.u) {
          ctx.fillStyle = fg
          ctx.fillRect(x, y + this.cellH - 2, runW, 1)
        }
        if (flags & FLAG_STRIKE) {
          ctx.fillStyle = fg
          ctx.fillRect(x, y + Math.floor(this.cellH / 2), runW, 1)
        }
        rowPlain += run.t
        col += run.t.length
      }

      // Highlight ⌘F search matches
      if (needle) {
        const lower = rowPlain.toLowerCase()
        let pos = lower.indexOf(needle)
        while (pos >= 0) {
          ctx.fillStyle = 'rgba(242, 92, 25, 0.34)'
          ctx.fillRect(padX + pos * this.cellW, y, needle.length * this.cellW, this.cellH)
          pos = lower.indexOf(needle, pos + needle.length)
        }
      }
    }

    // Draw cursor when live (not scrolled back)
    if (this.scrollOffset === 0 && this.cursorShown && (this.cursorVisible || !this.focused)) {
      const cx = padX + this.cursorX * this.cellW
      const cy = padY + this.cursorY * this.cellH
      ctx.fillStyle = this.palette.cursor
      ctx.strokeStyle = this.palette.cursor
      if (!this.focused) {
        ctx.lineWidth = 1.25
        ctx.strokeRect(cx + 0.5, cy + 0.5, this.cellW - 1, this.cellH - 1)
      }
      else if (this.cursorStyle === 'bar') {
        ctx.fillRect(cx, cy + 1, 2, this.cellH - 2)
      }
      else if (this.cursorStyle === 'underline') {
        ctx.fillRect(cx, cy + this.cellH - 2, this.cellW, 2)
      }
      else {
        ctx.globalAlpha = 0.72
        ctx.fillRect(cx, cy + 1, this.cellW, this.cellH - 2)
        ctx.globalAlpha = 1
      }
    }

    ctx.restore()
  }

  public dispose(): void {
    this.disposed = true
    if (this.rafId !== null) cancelAnimationFrame(this.rafId)
    if (this.blinkTimer) clearInterval(this.blinkTimer)
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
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
