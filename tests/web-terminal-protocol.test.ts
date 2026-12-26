import { describe, expect, it } from 'bun:test'
import {
  applyRunsFrame,
  applyRunsFrameDetailed,
  createInitialTerminalFrameState,
  extractSelectedText,
  findUrlAtColumn,
  parseRunsRow,
  runCellWidth,
} from '../resources/den/web-terminal-canvas'

describe('Web Canvas dend runs wire protocol parity', () => {
  it('parses dend tuple runs with ANSI indices, truecolor RGB, flags, wide chars, and OSC 8 URLs', () => {
    const row = parseRunsRow({
      w: true,
      r: [
        ['err', 1, null, 1],
        [' ', null, null, 0],
        ['den', '#f25c19', '#171311', 4, 'https://den.sh'],
        ['🦊', null, null, 64],
      ],
    })
    expect(row.wrapped).toBe(true)
    expect(row.runs).toHaveLength(4)
    expect(row.runs[0]).toEqual({ text: 'err', fg: 1, bg: null, flags: 1, url: undefined })
    expect(row.runs[2]).toEqual({ text: 'den', fg: '#f25c19', bg: '#171311', flags: 4, url: 'https://den.sh' })
    expect(runCellWidth(row.runs[3]!)).toBe(2)
  })

  it('applies snapshot, incremental row patch, scrollback paging, and session meta identically to CraftMacTerminalView', () => {
    const st = createInitialTerminalFrameState()
    expect(applyRunsFrame(st, {
      type: 'snapshot',
      seq: 10,
      lines: [
        { w: false, r: [['hello ', null, null, 0], ['world', 2, null, 1]] },
        { w: false, r: [['$ ', 3, null, 0]] },
      ],
      session: {
        cols: 100,
        rows: 30,
        scrollback_rows: 240,
        cursor: { x: 2, y: 1, visible: true, style: 'bar', blink: false },
        mouse_tracking: true,
        bracketed_paste: true,
      },
    })).toBe(true)

    expect(st.cols).toBe(100)
    expect(st.rows).toBe(30)
    expect(st.scrollbackRowCount).toBe(240)
    expect(st.cursorX).toBe(2)
    expect(st.cursorY).toBe(1)
    expect(st.cursorStyle).toBe('bar')
    expect(st.cursorBlink).toBe(false)
    expect(st.mouseTracking).toBe(true)
    expect(st.lastSeq).toBe(10)

    expect(applyRunsFrame(st, {
      type: 'patch',
      seq: 11,
      total: 2,
      patches: [[1, { w: false, r: [['$ ls', 3, null, 0]] }]],
      session: { cursor: { x: 4, y: 1, visible: true } },
    })).toBe(true)

    expect(st.lastSeq).toBe(11)
    expect(st.cursorX).toBe(4)
    expect(st.viewportRows[1]?.runs[0]?.text).toBe('$ ls')

    expect(applyRunsFrame(st, {
      type: 'scrollback',
      offset: 0,
      total_rows: 242,
      lines: [{ w: false, r: [['old line 0', null, null, 0]] }],
    })).toBe(true)
    expect(st.scrollbackCache.get(0)?.runs[0]?.text).toBe('old line 0')
    expect(st.scrollbackRowCount).toBe(240)
  })

  it('extracts selected text cleanly across normal and soft-wrapped rows', () => {
    const rows = [
      parseRunsRow({ w: true, r: [['hello-', null, null, 0]] }),
      parseRunsRow({ w: false, r: [['world   ', null, null, 0]] }),
      parseRunsRow({ w: false, r: [['next line', null, null, 0]] }),
    ]
    const text = extractSelectedText(rows, { startRow: 0, startCol: 0, endRow: 2, endCol: 4 })
    expect(text).toBe('hello-world\nnext')
  })

  it('tracks minimal dirty rows on incremental patch for partial canvas redraws', () => {
    const st = createInitialTerminalFrameState()
    const snap = applyRunsFrameDetailed(st, {
      type: 'snapshot',
      seq: 1,
      lines: [
        { w: false, r: [['row0', null, null, 0]] },
        { w: false, r: [['row1', null, null, 0]] },
        { w: false, r: [['row2', null, null, 0]] },
      ],
      session: { cursor: { x: 0, y: 1, visible: true } },
    })
    expect(snap.fullRedraw).toBe(true)

    const patch = applyRunsFrameDetailed(st, {
      type: 'patch',
      seq: 2,
      total: 3,
      patches: [[1, { w: false, r: [['row1 edited', null, null, 0]] }]],
      session: { cursor: { x: 11, y: 1, visible: true } },
    })
    expect(patch.fullRedraw).toBe(false)
    expect(patch.dirtyRows).toEqual([1])
  })

  it('detects plain-text HTTP(S) URLs for Cmd/Ctrl+click auto-linking', () => {
    const line = 'Server ready at https://github.com/den-shell/app, docs at http://127.0.0.1:47921/settings.'
    expect(findUrlAtColumn(line, 20)).toBe('https://github.com/den-shell/app')
    expect(findUrlAtColumn(line, 65)).toBe('http://127.0.0.1:47921/settings')
    expect(findUrlAtColumn(line, 2)).toBeNull()
  })
})
