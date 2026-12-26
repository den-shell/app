import { describe, expect, it } from 'bun:test'
import { encodeQrMatrix, renderQrSvg } from '../app/Desktop/qr'

describe('ISO/IEC 18004 QR Code encoder', () => {
  it('encodes short payloads into a valid 21x21 Version 1 QR matrix', () => {
    const m = encodeQrMatrix('HELLO')
    expect(m.length).toBe(21)
    expect(m[0]!.length).toBe(21)

    // Verify 7x7 top-left finder pattern outer ring & 3x3 inner core
    for (let i = 0; i < 7; i++) {
      expect(m[0]![i]).toBe(1)
      expect(m[6]![i]).toBe(1)
      expect(m[i]![0]).toBe(1)
      expect(m[i]![6]).toBe(1)
    }
    expect(m[1]![1]).toBe(0)
    expect(m[3]![3]).toBe(1)

    // Verify separator ring is light
    for (let i = 0; i <= 7; i++) {
      expect(m[7]![i]).toBe(0)
      expect(m[i]![7]).toBe(0)
    }

    // Verify horizontal and vertical timing patterns alternate 1,0,1,0...
    for (let i = 8; i < 21 - 8; i++) {
      expect(m[6]![i]).toBe(i % 2 === 0 ? 1 : 0)
      expect(m[i]![6]).toBe(i % 2 === 0 ? 1 : 0)
    }

    // Verify fixed dark module at (4*version + 9, 8) = (13, 8)
    expect(m[13]![8]).toBe(1)
  })

  it('scales cleanly to Version 3/4 for den://pair URLs with alignment patterns and SVG quiet zone', () => {
    const url = 'den://pair?host=100.88.14.9&port=7878&name=chriss-macbook-pro'
    const m = encodeQrMatrix(url)
    expect(m.length).toBe(33) // Version 4 (58 bytes > 55 V3 capacity)

    // Alignment pattern centered at (26, 26)
    expect(m[26]![26]).toBe(1)
    expect(m[25]![26]).toBe(0)
    expect(m[24]![26]).toBe(1)

    // Fixed dark module for Version 4 at (4*4 + 9, 8) = (25, 8)
    expect(m[25]![8]).toBe(1)

    const svg = renderQrSvg(m)
    expect(svg).toContain('viewBox="0 0 41 41"') // 33 + 4*2 quiet zone
    expect(svg).toContain('shape-rendering="crispEdges"')
  })
})
