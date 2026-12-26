/**
 * Zero-dependency ISO/IEC 18004 QR Code encoder (Byte mode, ECC Level L, Versions 1–6).
 * Generates genuinely scannable QR matrices for `den://pair?...` deep links across macOS, iOS, and Web.
 */

interface QrVersionSpec {
  version: number
  size: number
  dataCodewords: number
  ecCodewords: number
  alignmentCenters: readonly number[]
}

// ISO/IEC 18004 Table 9 — Error Correction Level L (all single-block for Versions 1–6)
const VERSION_SPECS: readonly QrVersionSpec[] = [
  { version: 1, size: 21, dataCodewords: 19, ecCodewords: 7, alignmentCenters: [] },
  { version: 2, size: 25, dataCodewords: 34, ecCodewords: 10, alignmentCenters: [6, 18] },
  { version: 3, size: 29, dataCodewords: 55, ecCodewords: 15, alignmentCenters: [6, 22] },
  { version: 4, size: 33, dataCodewords: 80, ecCodewords: 20, alignmentCenters: [6, 26] },
  { version: 5, size: 37, dataCodewords: 108, ecCodewords: 26, alignmentCenters: [6, 30] },
  { version: 6, size: 41, dataCodewords: 136, ecCodewords: 36, alignmentCenters: [6, 34] },
]

// GF(256) with primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11D)
const GF_EXP = new Uint8Array(512)
const GF_LOG = new Uint8Array(256)
{
  let x = 1
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x
    GF_LOG[x] = i
    x <<= 1
    if (x & 0x100) x ^= 0x11D
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255]!
}

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0
  return GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1])
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1)
    const root = GF_EXP[i]!
    for (let j = 0; j < poly.length; j++) {
      next[j] = next[j]! ^ poly[j]!
      next[j + 1] = next[j + 1]! ^ gfMul(poly[j]!, root)
    }
    poly = next
  }
  return poly
}

function rsRemainder(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGeneratorPoly(ecCount)
  const msg = new Uint8Array(data.length + ecCount)
  msg.set(data, 0)
  for (let i = 0; i < data.length; i++) {
    const coef = msg[i]!
    if (coef !== 0) {
      for (let j = 1; j < gen.length; j++) {
        msg[i + j] = msg[i + j]! ^ gfMul(gen[j]!, coef)
      }
    }
  }
  return msg.slice(data.length)
}

function selectVersion(byteLen: number): QrVersionSpec {
  // Byte mode needs 4-bit mode + 8-bit length + 8*N bits + up to 4-bit terminator
  const neededBytes = Math.ceil((4 + 8 + byteLen * 8) / 8)
  for (const spec of VERSION_SPECS) {
    if (neededBytes <= spec.dataCodewords) return spec
  }
  return VERSION_SPECS[VERSION_SPECS.length - 1]!
}

function buildCodewords(bytes: Uint8Array, spec: QrVersionSpec): Uint8Array {
  const bits: number[] = []
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1)
  }
  const maxBytes = Math.min(bytes.length, spec.dataCodewords - 2)
  // Mode indicator 0100 (Byte mode)
  pushBits(0b0100, 4)
  // Character count indicator (8 bits for Versions 1–9)
  pushBits(maxBytes, 8)
  for (let i = 0; i < maxBytes; i++) pushBits(bytes[i]!, 8)

  const capacityBits = spec.dataCodewords * 8
  // Terminator (up to 4 zero bits)
  for (let i = 0; i < 4 && bits.length < capacityBits; i++) bits.push(0)
  // Pad to byte boundary
  while (bits.length % 8 !== 0) bits.push(0)

  const data = new Uint8Array(spec.dataCodewords)
  const writtenBytes = bits.length / 8
  for (let i = 0; i < writtenBytes; i++) {
    let b = 0
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i * 8 + j]!
    data[i] = b
  }
  // ISO alternating pad bytes 0xEC, 0x11
  const padBytes = [0xEC, 0x11]
  for (let i = writtenBytes; i < spec.dataCodewords; i++) {
    data[i] = padBytes[(i - writtenBytes) % 2]!
  }

  const ec = rsRemainder(data, spec.ecCodewords)
  const out = new Uint8Array(data.length + ec.length)
  out.set(data, 0)
  out.set(ec, data.length)
  return out
}

function computeFormatBits(mask: number): number {
  // Error correction level L = 01 (2 bits) + 3-bit mask ID
  const data = (0b01 << 3) | (mask & 0b111)
  let rem = data << 10
  for (let i = 14; i >= 10; i--) {
    if ((rem >>> i) & 1) rem ^= 0b10100110111 << (i - 10)
  }
  return ((data << 10) | rem) ^ 0b101010000010010
}

function maskCondition(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0: return (r + c) % 2 === 0
    case 1: return r % 2 === 0
    case 2: return c % 3 === 0
    case 3: return (r + c) % 3 === 0
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0
    case 6: return ((((r * c) % 2) + ((r * c) % 3)) % 2) === 0
    default: return ((((r + c) % 2) + ((r * c) % 3)) % 2) === 0
  }
}

function writeFormatInfo(grid: number[][], mask: number): void {
  const n = grid.length
  const bits = computeFormatBits(mask)
  const bit = (i: number) => (bits >>> i) & 1

  // Top-left around finder
  for (let i = 0; i <= 5; i++) grid[8]![i] = bit(14 - i)
  grid[8]![7] = bit(8)
  grid[8]![8] = bit(7)
  grid[7]![8] = bit(6)
  for (let i = 0; i <= 5; i++) grid[5 - i]![8] = bit(5 - i)

  // Bottom-left vertical + top-right horizontal
  for (let i = 0; i <= 6; i++) grid[n - 1 - i]![8] = bit(14 - i)
  for (let i = 0; i <= 7; i++) grid[8]![n - 8 + i] = bit(7 - i)
}

function penaltyScore(grid: number[][]): number {
  const n = grid.length
  let score = 0

  // Rule 1: runs of 5+ same-color modules in rows & cols
  for (let r = 0; r < n; r++) {
    let runLen = 1
    for (let c = 1; c < n; c++) {
      if (grid[r]![c] === grid[r]![c - 1]) {
        runLen += 1
        if (runLen === 5) score += 3
        else if (runLen > 5) score += 1
      }
      else {
        runLen = 1
      }
    }
  }
  for (let c = 0; c < n; c++) {
    let runLen = 1
    for (let r = 1; r < n; r++) {
      if (grid[r]![c] === grid[r - 1]![c]) {
        runLen += 1
        if (runLen === 5) score += 3
        else if (runLen > 5) score += 1
      }
      else {
        runLen = 1
      }
    }
  }

  // Rule 2: 2x2 blocks
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = grid[r]![c]
      if (v === grid[r]![c + 1] && v === grid[r + 1]![c] && v === grid[r + 1]![c + 1]) {
        score += 3
      }
    }
  }

  // Rule 4: dark/light balance
  let dark = 0
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (grid[r]![c]) dark += 1
    }
  }
  const pct = (dark * 100) / (n * n)
  score += Math.floor(Math.abs(pct - 50) / 5) * 10
  return score
}

/** Encode UTF-8 text into a scannable ISO/IEC 18004 QR Code matrix (`0` = light, `1` = dark). */
export function encodeQrMatrix(payload: string): number[][] {
  const bytes = new TextEncoder().encode(payload)
  const spec = selectVersion(bytes.length)
  const n = spec.size
  const codewords = buildCodewords(bytes, spec)

  const base: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0))
  const isFunction: boolean[][] = Array.from({ length: n }, () => new Array<boolean>(n).fill(false))

  const setFn = (r: number, c: number, dark: boolean) => {
    if (r >= 0 && r < n && c >= 0 && c < n) {
      base[r]![c] = dark ? 1 : 0
      isFunction[r]![c] = true
    }
  }

  // 1. Finder patterns + 1-module separators
  const drawFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6
        const border = dr === 0 || dr === 6 || dc === 0 || dc === 6
        const center = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4
        setFn(top + dr, left + dc, inOuter && (border || center))
      }
    }
  }
  drawFinder(0, 0)
  drawFinder(0, n - 7)
  drawFinder(n - 7, 0)

  // 2. Timing patterns
  for (let i = 8; i < n - 8; i++) {
    setFn(6, i, i % 2 === 0)
    setFn(i, 6, i % 2 === 0)
  }

  // 3. Alignment patterns (Version 2+)
  for (const r of spec.alignmentCenters) {
    for (const c of spec.alignmentCenters) {
      if (isFunction[r]![c]) continue
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc))
          setFn(r + dr, c + dc, dist === 0 || dist === 2)
        }
      }
    }
  }

  // 4. Reserve format information modules & fixed dark module
  for (let i = 0; i <= 8; i++) {
    if (!isFunction[8]![i]) setFn(8, i, false)
    if (!isFunction[i]![8]) setFn(i, 8, false)
  }
  for (let i = n - 8; i < n; i++) {
    setFn(8, i, false)
    setFn(i, 8, false)
  }
  setFn(4 * spec.version + 9, 8, true)

  // 5. Place data + EC bits in standard 2-column upward/downward zigzag
  let bitIdx = 0
  const totalBits = codewords.length * 8
  let upward = true
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5 // skip vertical timing column
    for (let step = 0; step < n; step++) {
      const r = upward ? n - 1 - step : step
      for (let dx = 0; dx < 2; dx++) {
        const c = right - dx
        if (isFunction[r]![c]) continue
        let dark = false
        if (bitIdx < totalBits) {
          const byte = codewords[bitIdx >>> 3]!
          dark = ((byte >>> (7 - (bitIdx & 7))) & 1) === 1
          bitIdx += 1
        }
        base[r]![c] = dark ? 1 : 0
      }
    }
    upward = !upward
  }

  // 6. Pick the lowest-penalty mask (0–7) and write BCH format info
  let bestGrid: number[][] | null = null
  let bestScore = Number.POSITIVE_INFINITY
  for (let mask = 0; mask < 8; mask++) {
    const candidate = base.map((row, r) =>
      row.map((val, c) => (isFunction[r]![c] ? val : (maskCondition(mask, r, c) ? val ^ 1 : val))),
    )
    writeFormatInfo(candidate, mask)
    const sc = penaltyScore(candidate)
    if (sc < bestScore) {
      bestScore = sc
      bestGrid = candidate
    }
  }
  return bestGrid!
}

/** Render a QR matrix into a crisp SVG with a 4-module ISO quiet zone. */
export function renderQrSvg(matrix: number[][], dark = '#1a120d', light = '#fbf9f6'): string {
  const n = matrix.length
  const quiet = 4
  const dim = n + quiet * 2
  const rects: string[] = []
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (matrix[r]?.[c]) {
        rects.push(`<rect x="${c + quiet}" y="${r + quiet}" width="1" height="1"/>`)
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" width="180" height="180" shape-rendering="crispEdges" fill="${dark}"><rect width="${dim}" height="${dim}" fill="${light}"/>${rects.join('')}</svg>`
}
