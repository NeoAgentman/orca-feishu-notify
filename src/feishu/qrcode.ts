// Dependency-free ISO/IEC 18004 QR Code (Model 2, Byte mode, ECC Level L, Versions 1-20)
// SVG generator for rendering Feishu/Lark registration URLs in the HTML panel.

interface VersionSpec {
  version: number
  /** Total data codewords for ECC Level L */
  dataCodewords: number
  /** EC codewords per block */
  ecPerBlock: number
  /** [blockCount, dataCodewordsPerBlock] for group 1 and optional group 2 */
  groups: readonly [number, number][]
  /** Alignment pattern center coordinates */
  alignment: readonly number[]
}

// Standard ISO/IEC 18004 Table 9 (ECC Level L) & Annex E alignment coordinates, Versions 1-20.
const VERSION_SPECS: readonly VersionSpec[] = [
  { version: 1, dataCodewords: 19, ecPerBlock: 7, groups: [[1, 19]], alignment: [] },
  { version: 2, dataCodewords: 34, ecPerBlock: 10, groups: [[1, 34]], alignment: [6, 18] },
  { version: 3, dataCodewords: 55, ecPerBlock: 15, groups: [[1, 55]], alignment: [6, 22] },
  { version: 4, dataCodewords: 80, ecPerBlock: 20, groups: [[1, 80]], alignment: [6, 26] },
  { version: 5, dataCodewords: 108, ecPerBlock: 26, groups: [[1, 108]], alignment: [6, 30] },
  { version: 6, dataCodewords: 136, ecPerBlock: 18, groups: [[2, 68]], alignment: [6, 34] },
  { version: 7, dataCodewords: 156, ecPerBlock: 20, groups: [[2, 78]], alignment: [6, 22, 38] },
  { version: 8, dataCodewords: 194, ecPerBlock: 24, groups: [[2, 97]], alignment: [6, 24, 42] },
  { version: 9, dataCodewords: 232, ecPerBlock: 30, groups: [[2, 116]], alignment: [6, 26, 46] },
  { version: 10, dataCodewords: 274, ecPerBlock: 18, groups: [[2, 68], [2, 69]], alignment: [6, 28, 50] },
  { version: 11, dataCodewords: 324, ecPerBlock: 20, groups: [[4, 81]], alignment: [6, 30, 54] },
  { version: 12, dataCodewords: 370, ecPerBlock: 24, groups: [[2, 92], [2, 93]], alignment: [6, 32, 58] },
  { version: 13, dataCodewords: 428, ecPerBlock: 26, groups: [[4, 107]], alignment: [6, 34, 62] },
  { version: 14, dataCodewords: 461, ecPerBlock: 30, groups: [[3, 115], [1, 116]], alignment: [6, 26, 46, 66] },
  { version: 15, dataCodewords: 523, ecPerBlock: 22, groups: [[5, 87], [1, 88]], alignment: [6, 26, 48, 70] },
  { version: 16, dataCodewords: 589, ecPerBlock: 24, groups: [[5, 98], [1, 99]], alignment: [6, 26, 50, 74] },
  { version: 17, dataCodewords: 647, ecPerBlock: 28, groups: [[1, 107], [5, 108]], alignment: [6, 30, 54, 78] },
  { version: 18, dataCodewords: 721, ecPerBlock: 30, groups: [[5, 120], [1, 121]], alignment: [6, 30, 56, 82] },
  { version: 19, dataCodewords: 795, ecPerBlock: 28, groups: [[3, 113], [4, 114]], alignment: [6, 30, 58, 86] },
  { version: 20, dataCodewords: 861, ecPerBlock: 28, groups: [[3, 107], [5, 108]], alignment: [6, 34, 62, 90] }
]

// GF(256) with primitive polynomial 0x11D (x^8 + x^4 + x^3 + x^2 + 1)
const GF_EXP = new Uint8Array(512)
const GF_LOG = new Uint8Array(256)
{
  let x = 1
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x
    GF_LOG[x] = i
    x <<= 1
    if (x & 0x100) x ^= 0x11d
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255]
  }
}

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0
  return GF_EXP[GF_LOG[a] + GF_LOG[b]]
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1])
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1)
    const factor = GF_EXP[i]
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j]
      next[j + 1] ^= gfMul(poly[j], factor)
    }
    poly = next
  }
  return poly
}

function rsRemainder(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGeneratorPoly(ecCount)
  const rem = new Uint8Array(ecCount)
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ rem[0]
    rem.copyWithin(0, 1)
    rem[ecCount - 1] = 0
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j++) {
        rem[j] ^= gfMul(gen[j + 1], factor)
      }
    }
  }
  return rem
}

function selectVersion(byteLength: number): VersionSpec {
  for (const spec of VERSION_SPECS) {
    const countBits = spec.version <= 9 ? 8 : 16
    const totalBitsNeeded = 4 + countBits + byteLength * 8
    if (totalBitsNeeded <= spec.dataCodewords * 8) {
      return spec
    }
  }
  throw new Error(`QR payload too large (${byteLength} bytes; max supported is 858 bytes)`)
}

function encodeDataCodewords(bytes: Uint8Array, spec: VersionSpec): Uint8Array {
  const bits: number[] = []
  const pushBits = (value: number, length: number) => {
    for (let i = length - 1; i >= 0; i--) {
      bits.push((value >>> i) & 1)
    }
  }

  // Byte mode indicator: 0100
  pushBits(0b0100, 4)
  const countBits = spec.version <= 9 ? 8 : 16
  pushBits(bytes.length, countBits)
  for (const b of bytes) {
    pushBits(b, 8)
  }

  const maxBits = spec.dataCodewords * 8
  // Terminator (up to 4 zero bits)
  const terminator = Math.min(4, maxBits - bits.length)
  for (let i = 0; i < terminator; i++) bits.push(0)
  // Pad to byte boundary
  while (bits.length % 8 !== 0) bits.push(0)

  const out = new Uint8Array(spec.dataCodewords)
  let byteIdx = 0
  for (let i = 0; i < bits.length; i += 8) {
    let val = 0
    for (let j = 0; j < 8; j++) val = (val << 1) | bits[i + j]
    out[byteIdx++] = val
  }

  // Pad codewords alternating 0xEC, 0x11
  const padBytes = [0xec, 0x11]
  let padIdx = 0
  while (byteIdx < spec.dataCodewords) {
    out[byteIdx++] = padBytes[padIdx % 2]
    padIdx++
  }
  return out
}

function buildFinalCodewords(data: Uint8Array, spec: VersionSpec): Uint8Array {
  const dataBlocks: Uint8Array[] = []
  const ecBlocks: Uint8Array[] = []

  let offset = 0
  for (const [blockCount, blockSize] of spec.groups) {
    for (let b = 0; b < blockCount; b++) {
      const slice = data.subarray(offset, offset + blockSize)
      offset += blockSize
      dataBlocks.push(slice)
      ecBlocks.push(rsRemainder(slice, spec.ecPerBlock))
    }
  }

  const totalBytes = data.length + ecBlocks.length * spec.ecPerBlock
  const result = new Uint8Array(totalBytes)
  let outIdx = 0

  const maxDataLen = Math.max(...dataBlocks.map((b) => b.length))
  for (let i = 0; i < maxDataLen; i++) {
    for (const block of dataBlocks) {
      if (i < block.length) result[outIdx++] = block[i]
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const block of ecBlocks) {
      result[outIdx++] = block[i]
    }
  }
  return result
}

function computeFormatBits(mask: number): number {
  // ECC Level L = 01
  const data = (0b01 << 3) | (mask & 0b111)
  let rem = data << 10
  const poly = 0b10100110111
  for (let i = 14; i >= 10; i--) {
    if ((rem >>> i) & 1) rem ^= poly << (i - 10)
  }
  return ((data << 10) | rem) ^ 0b101010000010010
}

function computeVersionBits(version: number): number {
  let rem = version << 12
  const poly = 0b1111100100101
  for (let i = 17; i >= 12; i--) {
    if ((rem >>> i) & 1) rem ^= poly << (i - 12)
  }
  return (version << 12) | rem
}

function maskCondition(mask: number, row: number, col: number): boolean {
  switch (mask) {
    case 0: return (row + col) % 2 === 0
    case 1: return row % 2 === 0
    case 2: return col % 3 === 0
    case 3: return (row + col) % 3 === 0
    case 4: return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0
    case 5: return ((row * col) % 2) + ((row * col) % 3) === 0
    case 6: return (((row * col) % 2) + ((row * col) % 3)) % 2 === 0
    case 7: return (((row + col) % 2) + ((row * col) % 3)) % 2 === 0
    default: return false
  }
}

function penaltyScore(modules: boolean[][]): number {
  const n = modules.length
  let score = 0

  // Rule 1: 5+ consecutive same-color modules in row or col
  for (let r = 0; r < n; r++) {
    let runColor = modules[r][0]
    let runLen = 1
    for (let c = 1; c < n; c++) {
      if (modules[r][c] === runColor) {
        runLen++
        if (runLen === 5) score += 3
        else if (runLen > 5) score += 1
      } else {
        runColor = modules[r][c]
        runLen = 1
      }
    }
  }
  for (let c = 0; c < n; c++) {
    let runColor = modules[0][c]
    let runLen = 1
    for (let r = 1; r < n; r++) {
      if (modules[r][c] === runColor) {
        runLen++
        if (runLen === 5) score += 3
        else if (runLen > 5) score += 1
      } else {
        runColor = modules[r][c]
        runLen = 1
      }
    }
  }

  // Rule 2: 2x2 blocks of same color
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = modules[r][c]
      if (v === modules[r][c + 1] && v === modules[r + 1][c] && v === modules[r + 1][c + 1]) {
        score += 3
      }
    }
  }

  // Rule 3: finder-like 1:1:3:1:1 patterns
  const matchFinder = (arr: boolean[], i: number): boolean => {
    // 10111010000 or 00001011101
    if (i + 10 >= n) return false
    const a =
      arr[i] && !arr[i + 1] && arr[i + 2] && arr[i + 3] && arr[i + 4] && !arr[i + 5] && arr[i + 6] &&
      !arr[i + 7] && !arr[i + 8] && !arr[i + 9] && !arr[i + 10]
    const b =
      !arr[i] && !arr[i + 1] && !arr[i + 2] && !arr[i + 3] &&
      arr[i + 4] && !arr[i + 5] && arr[i + 6] && arr[i + 7] && arr[i + 8] && !arr[i + 9] && arr[i + 10]
    return a || b
  }
  for (let r = 0; r < n; r++) {
    for (let c = 0; c <= n - 11; c++) {
      if (matchFinder(modules[r], c)) score += 40
    }
  }
  const colBuf = new Array<boolean>(n)
  for (let c = 0; c < n; c++) {
    for (let r = 0; r < n; r++) colBuf[r] = modules[r][c]
    for (let r = 0; r <= n - 11; r++) {
      if (matchFinder(colBuf, r)) score += 40
    }
  }

  // Rule 4: dark module ratio balance
  let dark = 0
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (modules[r][c]) dark++
    }
  }
  const percent = (dark * 100) / (n * n)
  const k = Math.floor(Math.abs(percent - 50) / 5)
  score += k * 10

  return score
}

function buildMatrix(spec: VersionSpec, codewords: Uint8Array): boolean[][] {
  const size = spec.version * 4 + 17
  const isFunction: boolean[][] = Array.from({ length: size }, () => new Array(size).fill(false))
  const base: boolean[][] = Array.from({ length: size }, () => new Array(size).fill(false))

  const setFn = (r: number, c: number, dark: boolean) => {
    if (r >= 0 && r < size && c >= 0 && c < size) {
      isFunction[r][c] = true
      base[r][c] = dark
    }
  }

  // Finder patterns + separators
  const drawFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = top + dr
        const c = left + dc
        if (r < 0 || r >= size || c < 0 || c >= size) continue
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6
        const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6
        const inCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4
        setFn(r, c, inOuter && (onBorder || inCenter))
      }
    }
  }
  drawFinder(0, 0)
  drawFinder(0, size - 7)
  drawFinder(size - 7, 0)

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setFn(6, i, i % 2 === 0)
    setFn(i, 6, i % 2 === 0)
  }

  // Alignment patterns
  const coords = spec.alignment
  for (let i = 0; i < coords.length; i++) {
    for (let j = 0; j < coords.length; j++) {
      const isTopLeft = i === 0 && j === 0
      const isTopRight = i === 0 && j === coords.length - 1
      const isBottomLeft = i === coords.length - 1 && j === 0
      if (isTopLeft || isTopRight || isBottomLeft) continue
      const cr = coords[i]
      const cc = coords[j]
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc))
          setFn(cr + dr, cc + dc, dist === 2 || dist === 0)
        }
      }
    }
  }

  // Reserve format info areas + dark module
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      setFn(8, i, false)
      setFn(i, 8, false)
    }
  }
  for (let i = size - 8; i < size; i++) {
    setFn(8, i, false)
    setFn(i, 8, false)
  }
  setFn(size - 8, 8, true)

  // Version info for versions >= 7
  if (spec.version >= 7) {
    const vBits = computeVersionBits(spec.version)
    for (let i = 0; i < 18; i++) {
      const bit = ((vBits >>> i) & 1) === 1
      const r = Math.floor(i / 3)
      const c = size - 11 + (i % 3)
      setFn(r, c, bit)
      setFn(c, r, bit)
    }
  }

  // Place data bits in upward/downward 2-column zig-zag
  let bitIdx = 0
  const totalBits = codewords.length * 8
  let upward = true
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step
      for (let dc = 0; dc < 2; dc++) {
        const c = right - dc
        if (!isFunction[r][c]) {
          let dark = false
          if (bitIdx < totalBits) {
            dark = ((codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1) === 1
            bitIdx++
          }
          base[r][c] = dark
        }
      }
    }
    upward = !upward
  }

  // Evaluate all 8 masks and pick lowest penalty
  let bestMatrix: boolean[][] = base
  let bestPenalty = Number.POSITIVE_INFINITY

  for (let mask = 0; mask < 8; mask++) {
    const candidate = base.map((row) => row.slice())
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (!isFunction[r][c] && maskCondition(mask, r, c)) {
          candidate[r][c] = !candidate[r][c]
        }
      }
    }

    // Write format info bits
    const fmt = computeFormatBits(mask)
    for (let i = 0; i <= 5; i++) candidate[i][8] = ((fmt >>> i) & 1) === 1
    candidate[7][8] = ((fmt >>> 6) & 1) === 1
    candidate[8][8] = ((fmt >>> 7) & 1) === 1
    candidate[8][7] = ((fmt >>> 8) & 1) === 1
    for (let i = 9; i < 15; i++) candidate[8][14 - i] = ((fmt >>> i) & 1) === 1

    for (let i = 0; i < 8; i++) candidate[8][size - 1 - i] = ((fmt >>> i) & 1) === 1
    for (let i = 8; i < 15; i++) candidate[size - 15 + i][8] = ((fmt >>> i) & 1) === 1

    const score = penaltyScore(candidate)
    if (score < bestPenalty) {
      bestPenalty = score
      bestMatrix = candidate
    }
  }

  return bestMatrix
}

export function encodeQrMatrix(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text)
  const spec = selectVersion(bytes.length)
  const data = encodeDataCodewords(bytes, spec)
  const finalCodewords = buildFinalCodewords(data, spec)
  return buildMatrix(spec, finalCodewords)
}

export function renderQrSvg(text: string, quietZone = 4): string {
  const matrix = encodeQrMatrix(text)
  const n = matrix.length
  const total = n + quietZone * 2
  const paths: string[] = []

  for (let r = 0; r < n; r++) {
    let c = 0
    while (c < n) {
      if (!matrix[r][c]) {
        c++
        continue
      }
      const start = c
      while (c < n && matrix[r][c]) c++
      const len = c - start
      paths.push(`M${start + quietZone} ${r + quietZone}h${len}v1h-${len}z`)
    }
  }

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges" role="img" aria-label="Feishu QR Code">` +
    `<rect width="${total}" height="${total}" fill="#ffffff"/>` +
    `<path d="${paths.join('')}" fill="#000000"/>` +
    `</svg>`
  )
}

export function renderQrSvgDataUri(text: string, quietZone = 4): string {
  const svg = renderQrSvg(text, quietZone)
  return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`
}
