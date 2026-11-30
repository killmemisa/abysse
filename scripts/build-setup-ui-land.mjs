// Bakes the app globe's land (src/components/orbita/scene/geo-data.js) into the setup window's
// src-tauri/packages/windows/setup-ui/assets/land-360x180.bin: one bit per degree, rows from the north,
// columns from 180° W, most significant bit first. A degree is land when at least a third of it is.
// Run with Node from anywhere: node scripts/build-setup-ui-land.mjs [--ascii]
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { ORBITA_GEO } from '../src/components/orbita/scene/geo-data.js'

const here = join(dirname(fileURLToPath(import.meta.url)), '../src-tauri/packages/windows/setup-ui/assets')
const W = 360
const H = 180
const SUB = 4
const SW = W * SUB
const SH = H * SUB

function decodeRings(str, alphabet) {
  const map = new Int16Array(128).fill(-1)
  for (let i = 0; i < alphabet.length; i++) map[alphabet.charCodeAt(i)] = i
  let pos = 0
  const read = () => {
    let result = 0
    let shift = 1
    let c
    do {
      c = map[str.charCodeAt(pos++)]
      result += (c & 31) * shift
      shift *= 32
    } while (c & 32)
    return result % 2 ? -(result + 1) / 2 : result / 2
  }
  const rings = []
  while (pos < str.length) {
    const n = read()
    const ring = new Float64Array(n * 2)
    let x = 0
    let y = 0
    for (let i = 0; i < n; i++) {
      x += read()
      y += read()
      ring[i * 2] = x
      ring[i * 2 + 1] = y
    }
    rings.push(ring)
  }
  return rings
}

const k = SW / (360 * ORBITA_GEO.q)
const rings = decodeRings(ORBITA_GEO.land, ORBITA_GEO.alphabet)
// Edges bucketed by the sample rows they cross.
const rows = Array.from({ length: SH }, () => [])
for (const ring of rings) {
  const n = ring.length / 2
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n
    const x0 = ring[i * 2] * k
    const y0 = ring[i * 2 + 1] * k
    const x1 = ring[j * 2] * k
    const y1 = ring[j * 2 + 1] * k
    if (y0 === y1) continue
    const top = Math.max(0, Math.ceil(Math.min(y0, y1) - 0.5))
    const bottom = Math.min(SH - 1, Math.floor(Math.max(y0, y1) - 0.5))
    for (let r = top; r <= bottom; r++) {
      const y = r + 0.5
      if (y < Math.min(y0, y1) || y >= Math.max(y0, y1)) continue
      rows[r].push(x0 + ((y - y0) / (y1 - y0)) * (x1 - x0))
    }
  }
}

// Even-odd spans of the whole path, wrapped around the antimeridian like the app's three offset fills.
const samples = new Uint8Array(SW * SH)
for (let r = 0; r < SH; r++) {
  const xs = rows[r].sort((a, b) => a - b)
  for (let i = 0; i + 1 < xs.length; i += 2) {
    const from = Math.ceil(xs[i] - 0.5)
    const to = Math.floor(xs[i + 1] - 0.5)
    for (let c = from; c <= to; c++) samples[r * SW + (((c % SW) + SW) % SW)] = 1
  }
}

const bits = new Uint8Array((W * H) / 8)
let land = 0
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    let count = 0
    for (let sy = 0; sy < SUB; sy++)
      for (let sx = 0; sx < SUB; sx++) count += samples[(y * SUB + sy) * SW + x * SUB + sx]
    if (count * 3 >= SUB * SUB) {
      const i = y * W + x
      bits[i >> 3] |= 0x80 >> (i & 7)
      land++
    }
  }
}
writeFileSync(join(here, 'land-360x180.bin'), bits)
console.log(`land-360x180.bin: ${land} of ${W * H} degrees are land`)
if (process.argv.includes('--ascii')) {
  for (let y = 0; y < H; y += 4) {
    let line = ''
    for (let x = 0; x < W; x += 2) line += bits[(y * W + x) >> 3] & (0x80 >> ((y * W + x) & 7)) ? '#' : '.'
    console.log(line)
  }
}
