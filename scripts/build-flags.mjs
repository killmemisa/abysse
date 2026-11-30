// Builds the country flags of the interface: one SVG per country in src/public/flags/ and
// the list of their codes in src/components/orbita/flag-codes.ts.
// Source: the bundled Twemoji Mozilla font (src/assets/fonts/Twemoji.Mozilla.ttf, COLRv0);
// Twemoji graphics are CC-BY 4.0, see src/public/THIRD_PARTY_NOTICES.md.
// Every flag is redrawn into one 3:2 frame (30×20) with square corners; the frame's own
// radius and hairline come from CSS (src/components/orbita/orbita.css).
// Run: node scripts/build-flags.mjs   (Node only, no packages; a directory argument writes
// only the SVGs there, for a preview)
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..')
const FONT = path.join(ROOT, 'src/assets/fonts/Twemoji.Mozilla.ttf')
const OUTPUT = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.join(ROOT, 'src/public/flags')
const CODES_MODULE = path.join(ROOT, 'src/components/orbita/flag-codes.ts')

// Twemoji draws a flag as a 36×26 rounded rectangle (corner radius 4) inside its 36×36 box.
const UNIT = 1200 / 36
const RADIUS = 4 * UNIT
const W = 30
const H = 20
// Flags Twemoji draws in their own proportions: the field is extended to the frame
// (square flags) or the flag is centred as it is (Nepal's pennant).
const FIT = { CH: 'extend', VA: 'extend', NP: 'contain' }
// Stripe patterns flags use, as lines across the flag in nths of its height:
// three equal stripes, 1:2:1, 2:1:1, four equal, 2:1:2, six equal, 1:1:2:1:1.
const STRIPES = new Set([
  '3:1,2',
  '4:1,3',
  '4:2,3',
  '4:1,2,3',
  '5:2,3',
  '6:1,2,3,4,5',
  '6:1,2,4,5',
])
// Stripes Twemoji drew near one of those patterns that are really 1:2:1 (Lebanon),
// 3:4:3 (Lesotho), 2:3:2 (Tajikistan), 2:1:4:1:2 (Suriname) or a cross (Martinique).
const UNEVEN = new Set(['LB', 'LS', 'TJ', 'SR', 'MQ'])
// Not a place an address can be in.
const SKIP = new Set(['UN'])

const buf = fs.readFileSync(FONT)
const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
const u16 = (o) => dv.getUint16(o)
const i16 = (o) => dv.getInt16(o)
const u32 = (o) => dv.getUint32(o)
const tables = {}
for (let i = 0; i < u16(4); i++) {
  const r = 12 + i * 16
  tables[String.fromCharCode(...buf.subarray(r, r + 4))] = u32(r + 8)
}
const longLoca = i16(tables.head + 50) === 1
const loca = (g) =>
  longLoca ? u32(tables.loca + g * 4) : u16(tables.loca + g * 2) * 2

function characterMap() {
  const base = tables.cmap
  for (let i = 0; i < u16(base + 2); i++) {
    const r = base + 4 + i * 8
    const off = base + u32(r + 4)
    if (u16(r) !== 3 || u16(r + 2) !== 10 || u16(off) !== 12) continue
    const map = new Map()
    for (let k = 0; k < u32(off + 12); k++) {
      const g = off + 16 + k * 12
      for (let c = u32(g); c <= u32(g + 4); c++)
        map.set(c, u32(g + 8) + c - u32(g))
    }
    return map
  }
  throw new Error('the font has no full Unicode character map')
}

function coverage(off) {
  const list = []
  if (u16(off) === 1) {
    for (let i = 0; i < u16(off + 2); i++) list.push(u16(off + 4 + i * 2))
  } else {
    for (let i = 0; i < u16(off + 2); i++) {
      const r = off + 4 + i * 6
      for (let g = u16(r); g <= u16(r + 2); g++) list.push(g)
    }
  }
  return list
}

/** Two-glyph ligatures of GSUB: "first second" → ligature glyph. */
function ligatures() {
  const pairs = new Map()
  const lookups = tables.GSUB + u16(tables.GSUB + 8)
  for (let i = 0; i < u16(lookups); i++) {
    const lookup = lookups + u16(lookups + 2 + i * 2)
    for (let s = 0; s < u16(lookup + 4); s++) {
      let type = u16(lookup)
      let table = lookup + u16(lookup + 6 + s * 2)
      if (type === 7) {
        type = u16(table + 2)
        table += u32(table + 4)
      }
      if (type !== 4) continue
      coverage(table + u16(table + 2)).forEach((first, k) => {
        const set = table + u16(table + 6 + k * 2)
        for (let j = 0; j < u16(set); j++) {
          const lig = set + u16(set + 2 + j * 2)
          if (u16(lig + 2) === 2)
            pairs.set(`${first} ${u16(lig + 4)}`, u16(lig))
        }
      })
    }
  }
  return pairs
}

function colorLayers(glyph) {
  const colr = tables.COLR
  const records = colr + u32(colr + 4)
  const layers = colr + u32(colr + 8)
  let lo = 0
  let hi = u16(colr + 2) - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const r = records + mid * 6
    if (u16(r) < glyph) lo = mid + 1
    else if (u16(r) > glyph) hi = mid - 1
    else
      return Array.from({ length: u16(r + 4) }, (_, k) => {
        const l = layers + (u16(r + 2) + k) * 4
        return { glyph: u16(l), color: color(u16(l + 2)) }
      })
  }
  return null
}

function color(index) {
  const o = tables.CPAL + u32(tables.CPAL + 8) + index * 4
  const [b, g, r, a] = buf.subarray(o, o + 4)
  if (a !== 255) throw new Error(`translucent colour ${index}`)
  const hex = [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')
  return '#' + (/^(.)\1(.)\2(.)\3$/.test(hex) ? hex[0] + hex[2] + hex[4] : hex)
}

/** Contours of a glyph in font units: [{ x, y, on }]. */
function contours(glyph) {
  const start = tables.glyf + loca(glyph)
  if (tables.glyf + loca(glyph + 1) <= start) return []
  const count = i16(start)
  if (count < 0) {
    const out = []
    let p = start + 10
    for (let more = true; more; ) {
      const flags = u16(p)
      const part = u16(p + 2)
      p += 4
      const words = flags & 1
      const dx = words ? i16(p) : dv.getInt8(p)
      const dy = words ? i16(p + 2) : dv.getInt8(p + 1)
      p += words ? 4 : 2
      if (!(flags & 2)) throw new Error('composite glyph placed by points')
      const f2 = (o) => i16(o) / 16384
      let [a, b, c, d] = [1, 0, 0, 1]
      if (flags & 8) {
        a = d = f2(p)
        p += 2
      } else if (flags & 0x40) {
        a = f2(p)
        d = f2(p + 2)
        p += 4
      } else if (flags & 0x80) {
        ;[a, b, c, d] = [f2(p), f2(p + 2), f2(p + 4), f2(p + 6)]
        p += 8
      }
      for (const contour of contours(part))
        out.push(
          contour.map((pt) => ({
            x: a * pt.x + c * pt.y + dx,
            y: b * pt.x + d * pt.y + dy,
            on: pt.on,
          })),
        )
      more = !!(flags & 0x20)
    }
    return out
  }
  const ends = Array.from({ length: count }, (_, i) => u16(start + 10 + i * 2))
  const total = count ? ends[count - 1] + 1 : 0
  let p = start + 10 + count * 2
  p += 2 + u16(p)
  const flags = []
  while (flags.length < total) {
    const f = buf[p++]
    flags.push(f)
    if (f & 8) for (let n = buf[p++]; n > 0; n--) flags.push(f)
  }
  const read = (short, same) => {
    let value = 0
    return flags.map((f) => {
      if (f & short) value += f & same ? buf[p++] : -buf[p++]
      else if (!(f & same)) {
        value += i16(p)
        p += 2
      }
      return value
    })
  }
  const xs = read(2, 16)
  const ys = read(4, 32)
  let from = 0
  return ends.map((end) => {
    const contour = []
    for (let k = from; k <= end; k++)
      contour.push({ x: xs[k], y: ys[k], on: !!(flags[k] & 1) })
    from = end + 1
    return contour
  })
}

/**
 * Twemoji's flags have round corners; the frame rounds them itself, so every contour
 * that runs along a corner arc is redrawn along the square corner instead. A point
 * where another edge meets the arc moves along that edge out to the square's side,
 * so neighbouring shapes stay joined.
 */
function squareCorners(contour, box) {
  const corners = [
    { x: box.x0, y: box.y0, cx: box.x0 + RADIUS, cy: box.y0 + RADIUS },
    { x: box.x1, y: box.y0, cx: box.x1 - RADIUS, cy: box.y0 + RADIUS },
    { x: box.x0, y: box.y1, cx: box.x0 + RADIUS, cy: box.y1 - RADIUS },
    { x: box.x1, y: box.y1, cx: box.x1 - RADIUS, cy: box.y1 - RADIUS },
  ]
  const zoneOf = (p) =>
    corners.findIndex(
      (c) =>
        Math.abs(p.x - c.x) <= RADIUS + 1.5 &&
        Math.abs(p.y - c.y) <= RADIUS + 1.5 &&
        Math.abs(p.x - c.cx) <= RADIUS + 1.5 &&
        Math.abs(p.y - c.cy) <= RADIUS + 1.5 &&
        (p.on
          ? Math.abs(Math.hypot(p.x - c.cx, p.y - c.cy) - RADIUS) <= 3
          : Math.hypot(p.x - c.cx, p.y - c.cy) >= RADIUS - 3),
    )
  const zones = contour.map(zoneOf)
  const n = contour.length
  // A run starts wherever the zone changes; a contour inside one corner is a sliver.
  const first = zones.findIndex((z, i) => z !== zones[(i - 1 + n) % n])
  if (first < 0) return zones[0] < 0 ? contour : null
  const out = []
  const onSide = (p, c) => ({
    vertical: Math.abs(p.x - c.x) <= 1.5,
    horizontal: Math.abs(p.y - c.y) <= 1.5,
  })
  // Where the edge from `from` through `p` meets the square's sides near this corner.
  const extend = (from, p, c) => {
    const dx = p.x - from.x
    const dy = p.y - from.y
    const hits = []
    if (Math.abs(dx) > 1e-9) {
      const t = (c.x - p.x) / dx
      const y = p.y + t * dy
      if (t >= -1e-9 && Math.abs(y - c.y) <= RADIUS + 1.5)
        hits.push({ t, x: c.x, y })
    }
    if (Math.abs(dy) > 1e-9) {
      const t = (c.y - p.y) / dy
      const x = p.x + t * dx
      if (t >= -1e-9 && Math.abs(x - c.x) <= RADIUS + 1.5)
        hits.push({ t, x, y: c.y })
    }
    hits.sort((a, b) => a.t - b.t)
    if (hits.length) return { x: hits[0].x, y: hits[0].y, on: true }
    // Along the radius when the edge runs parallel to the sides.
    const r = Math.hypot(p.x - c.cx, p.y - c.cy) || 1
    const k = Math.min(
      Math.abs(RADIUS / ((p.x - c.cx) / r || 1e-9)),
      Math.abs(RADIUS / ((p.y - c.cy) / r || 1e-9)),
    )
    return {
      x: c.cx + ((p.x - c.cx) / r) * k,
      y: c.cy + ((p.y - c.cy) / r) * k,
      on: true,
    }
  }
  const place = (p, neighbour, c) => {
    const side = onSide(p, c)
    if (p.on && (side.vertical || side.horizontal))
      return { x: p.x, y: p.y, on: true }
    return extend(neighbour, p, c)
  }
  for (let k = 0; k < n; ) {
    const i = (first + k) % n
    const zone = zones[i]
    const run = []
    for (let j = i; zones[j] === zone && run.length < n; j = (j + 1) % n)
      run.push(contour[j])
    k += run.length
    if (zone < 0) {
      out.push(...run)
      continue
    }
    const c = corners[zone]
    const head = place(run[0], contour[(i - 1 + n) % n], c)
    const tail = place(run.at(-1), contour[(i + run.length) % n], c)
    const a = onSide(head, c)
    const b = onSide(tail, c)
    out.push(head)
    if (
      (a.vertical && !a.horizontal && b.horizontal && !b.vertical) ||
      (a.horizontal && !a.vertical && b.vertical && !b.horizontal)
    )
      out.push({ x: c.x, y: c.y, on: true })
    if (tail.x !== head.x || tail.y !== head.y) out.push(tail)
  }
  return out
}

/**
 * Borders drawn inside the flag (Guam, Montenegro, Sri Lanka) follow the round corners
 * with arcs around the same centres; they get square corners too. Returns null when
 * the contour has no such arc.
 */
function squareInnerCorners(contour, box) {
  const centres = [
    { cx: box.x0 + RADIUS, cy: box.y0 + RADIUS, sx: -1, sy: -1 },
    { cx: box.x1 - RADIUS, cy: box.y0 + RADIUS, sx: 1, sy: -1 },
    { cx: box.x0 + RADIUS, cy: box.y1 - RADIUS, sx: -1, sy: 1 },
    { cx: box.x1 - RADIUS, cy: box.y1 - RADIUS, sx: 1, sy: 1 },
  ]
  let out = null
  for (const c of centres) {
    // Tangent points of a quarter arc: level with the centre, or straight above/below it.
    const tangent = (p) => {
      if (!p.on) return 0
      const dx = (p.x - c.cx) * c.sx
      const dy = (p.y - c.cy) * c.sy
      if (
        Math.abs(p.y - c.cy) <= 1.5 &&
        dx >= 2 * UNIT &&
        dx <= RADIUS - UNIT / 2
      )
        return dx
      if (
        Math.abs(p.x - c.cx) <= 1.5 &&
        dy >= 2 * UNIT &&
        dy <= RADIUS - UNIT / 2
      )
        return dy
      return 0
    }
    const pts = out ?? contour
    const m = pts.length
    for (let i = 0; i < m; i++) {
      const r = tangent(pts[i])
      if (!r) continue
      let j = (i + 1) % m
      let steps = 0
      const onArc = (p) => {
        const dx = (p.x - c.cx) * c.sx
        const dy = (p.y - c.cy) * c.sy
        const d = Math.hypot(dx, dy)
        return (
          dx >= -1.5 &&
          dy >= -1.5 &&
          (p.on ? Math.abs(d - r) <= 3 : d >= r - 3 && d <= r * 1.45)
        )
      }
      while (
        steps < 16 &&
        j !== i &&
        onArc(pts[j]) &&
        !(tangent(pts[j]) && Math.abs(tangent(pts[j]) - r) <= 3)
      ) {
        j = (j + 1) % m
        steps++
      }
      const end = pts[j]
      if (
        j === i ||
        steps === 0 ||
        !(tangent(end) && Math.abs(tangent(end) - r) <= 3)
      )
        continue
      // The two tangent points must lie on different axes through the centre.
      if (Math.abs(pts[i].y - c.cy) <= 1.5 === Math.abs(end.y - c.cy) <= 1.5)
        continue
      const corner = { x: c.cx + c.sx * r, y: c.cy + c.sy * r, on: true }
      const next = []
      for (let k = 0; k < m; k++) {
        const inside = j > i ? k > i && k < j : k > i || k < j
        if (!inside) next.push(pts[k])
        if (k === i) next.push(corner)
      }
      out = next
      break
    }
  }
  return out
}

/**
 * Twemoji fits the stripes of a flag to its 26-unit grid, so equal stripes come
 * out 9/9/8 or 8/10/8. Lines across the whole flag move back to the simple
 * fraction of the height they stand for (halves to sixths: thirds for Russia,
 * 2:1:2 for Latvia, 1:2:1 for Spain). Only the horizontal edges on those lines
 * move; emblems and triangles keep their shape. Flags whose stripes Twemoji drew
 * close to such a fraction but which have other proportions are left as drawn.
 */
function evenBands(code, shapes, box, crop) {
  if (UNEVEN.has(code)) return
  const width = box.x1 - box.x0
  // Fractions of the height the frame shows, after the crop.
  const top = box.y1 - crop * UNIT
  const shown = box.y1 - box.y0 - 2 * crop * UNIT
  // Horizontal edges by height; a line counts when they cover the whole width.
  const rows = []
  for (const { contours: list } of shapes)
    for (const contour of list)
      contour.forEach((p, i) => {
        const q = contour[(i + 1) % contour.length]
        if (!p.on || !q.on || Math.abs(p.y - q.y) > 1) return
        const y = (p.y + q.y) / 2
        let row = rows.find((r) => Math.abs(r.y - y) <= 2)
        if (!row) rows.push((row = { y, spans: [] }))
        row.spans.push([Math.min(p.x, q.x), Math.max(p.x, q.x)])
      })
  const lines = []
  for (const { y, spans } of rows) {
    if ((box.y1 - y) / UNIT < crop + 0.5 || (y - box.y0) / UNIT < crop + 0.5)
      continue
    spans.sort((a, b) => a[0] - b[0])
    let covered = 0
    let end = box.x0
    for (const [from, to] of spans) {
      if (from > end + 2) continue
      covered += Math.max(0, to - end)
      end = Math.max(end, to)
    }
    if (covered >= width - 3) lines.push((top - y) / shown)
  }
  if (lines.length < 2) return
  lines.sort((a, b) => a - b)
  for (let n = 3; n <= 6; n++) {
    const ks = lines.map((t) => Math.round(t * n))
    const fits = lines.every((t, i) => Math.abs(t - ks[i] / n) <= 0.045)
    if (!fits || !STRIPES.has(`${n}:${ks.join(',')}`)) continue
    if (lines.every((t, i) => Math.abs(t - ks[i] / n) * shown < 3)) return
    const moves = lines.map((t, i) => ({
      y: top - t * shown,
      to: top - (ks[i] / n) * shown,
    }))
    // A corner of a band, or of a shape that meets the line square (Kuwait's
    // trapezoid); a slanted corner on the line (a triangle's) stays.
    const square = (a, b) =>
      a.on && b.on && (Math.abs(a.y - b.y) <= 2 || Math.abs(a.x - b.x) <= 2)
    for (const shape of shapes)
      shape.contours = shape.contours.map((c) =>
        c.map((p, i) => {
          const move = moves.find((m) => Math.abs(p.y - m.y) <= 2)
          const corner =
            square(p, c[(i + 1) % c.length]) ||
            square(p, c[(i - 1 + c.length) % c.length])
          return move && corner ? { ...p, y: move.to } : p
        }),
      )
    return
  }
}

/** How a flag's 36×26 field becomes the 30×20 frame without visible harm. */
function fitOf(code, shapes, box, bordered) {
  const fit = FIT[code]
  const width = (box.x1 - box.x0) / UNIT
  const height = (box.y1 - box.y0) / UNIT
  if (fit === 'contain') {
    const s = H / height
    return { sx: s, sy: s, x: W / 2 - (width * s) / 2, y: 0, extend: 0 }
  }
  if (fit === 'extend') {
    const s = H / height
    return { sx: s, sy: s, x: 0, y: 0, extend: (W / s - width) / 2 }
  }
  let curves = false
  let stripes = false
  const small = []
  for (const { contours: list } of shapes)
    for (const contour of list) {
      if (contour.some((p) => !p.on)) curves = true
      const ys = contour.map((p) => p.y)
      const xs = contour.map((p) => p.x)
      if (Math.max(...xs) - Math.min(...xs) < 0.4 * (box.x1 - box.x0))
        small.push({
          top: (box.y1 - Math.max(...ys)) / UNIT,
          bottom: (Math.min(...ys) - box.y0) / UNIT,
          height: (Math.max(...ys) - Math.min(...ys)) / UNIT,
        })
      contour.forEach((p, i) => {
        const q = contour[(i + 1) % contour.length]
        const across = Math.abs(p.y - q.y) <= 1 && p.on && q.on
        const inside = p.y > box.y0 + UNIT && p.y < box.y1 - UNIT
        const fromSide = [p.x, q.x].some(
          (x) => Math.abs(x - box.x0) <= 1.5 || Math.abs(x - box.x1) <= 1.5,
        )
        if (
          across &&
          inside &&
          fromSide &&
          Math.abs(p.x - q.x) >= (box.x1 - box.x0) / 8
        )
          stripes = true
      })
    }
  // Without curves the field may be stretched; with them it is cropped, by half
  // where cropping would also thin the stripes along the top and bottom. A border
  // must keep its width all round and a small shape near the edge (Grenada's stars)
  // must stay whole, so those flags are stretched too.
  let crop = !curves || bordered ? 0 : stripes ? 0.5 : 1
  const cut = (gap, height) =>
    gap > 0.05 && gap < crop && (crop - gap) / height > 0.15
  if (small.some((s) => cut(s.top, s.height) || cut(s.bottom, s.height)))
    crop = 0
  const sy = H / (height - 2 * crop)
  return { sx: W / width, sy, x: 0, y: -crop * sy, extend: 0, crop }
}

const round = (value) => Math.round(value * 100) / 100
const number = (value) =>
  round(value)
    .toString()
    .replace(/^(-?)0\./, '$1.')

/** SVG path data of contours in frame units: relative commands, two decimals. */
function pathData(list) {
  let out = ''
  let previous = ''
  let lastNumber = ''
  let cx = 0
  let cy = 0
  const write = (command, values) => {
    if (command !== previous || 'Mmz'.includes(command)) {
      out += command
      lastNumber = ''
    }
    for (const value of values) {
      const text = number(value)
      if (
        lastNumber &&
        text[0] !== '-' &&
        !(text[0] === '.' && lastNumber.includes('.'))
      )
        out += ' '
      out += text
      lastNumber = text
    }
    previous = command
  }
  const line = (p) => {
    if (p.x === cx && p.y === cy) return
    if (p.y === cy) write('h', [p.x - cx])
    else if (p.x === cx) write('v', [p.y - cy])
    else write('l', [p.x - cx, p.y - cy])
    cx = p.x
    cy = p.y
  }
  const curve = (c, p) => {
    // A control point on the chord draws a straight line.
    if (Math.abs((c.x - cx) * (p.y - cy) - (c.y - cy) * (p.x - cx)) < 1e-4)
      return line(p)
    write('q', [c.x - cx, c.y - cy, p.x - cx, p.y - cy])
    cx = p.x
    cy = p.y
  }
  for (const contour of list) {
    const rounded = contour.map((p) => ({
      x: round(p.x),
      y: round(p.y),
      on: p.on,
    }))
    const pts = rounded.filter((p, i) => {
      const q = rounded[(i - 1 + rounded.length) % rounded.length]
      return p.x !== q.x || p.y !== q.y || p.on !== q.on
    })
    // A corner point between two others on one straight line draws nothing.
    for (let changed = true; changed && pts.length > 3; ) {
      changed = false
      for (let i = pts.length - 1; i >= 0 && pts.length > 3; i--) {
        const a = pts[(i - 1 + pts.length) % pts.length]
        const p = pts[i]
        const b = pts[(i + 1) % pts.length]
        if (!a.on || !p.on || !b.on) continue
        const cross = (p.x - a.x) * (b.y - a.y) - (p.y - a.y) * (b.x - a.x)
        const along = (p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)
        if (
          Math.abs(cross) < 1e-6 &&
          along >= 0 &&
          along <= (b.x - a.x) ** 2 + (b.y - a.y) ** 2
        ) {
          pts.splice(i, 1)
          changed = true
        }
      }
    }
    if (pts.length < 3) continue
    const n = pts.length
    let s = pts.findIndex((p) => p.on)
    const implied = s < 0
    if (implied) s = 0
    const start = implied
      ? {
          x: round((pts[0].x + pts[n - 1].x) / 2),
          y: round((pts[0].y + pts[n - 1].y) / 2),
        }
      : pts[s]
    if (out) write('m', [start.x - cx, start.y - cy])
    else write('M', [start.x, start.y])
    cx = start.x
    cy = start.y
    let control = null
    for (let k = implied ? 0 : 1; k <= (implied ? n - 1 : n); k++) {
      const p = pts[(s + k) % n]
      if (p.on) {
        // The closing line is drawn by z.
        if (control) curve(control, p)
        else if (k < n) line(p)
        control = null
      } else {
        if (control)
          curve(control, {
            x: round((control.x + p.x) / 2),
            y: round((control.y + p.y) / 2),
          })
        control = p
      }
    }
    if (control) curve(control, start)
    write('z', [])
    cx = start.x
    cy = start.y
  }
  return out
}

const cmap = characterMap()
const pairs = ligatures()
fs.mkdirSync(OUTPUT, { recursive: true })
const codes = []
let bytes = 0
for (let a = 0; a < 26; a++)
  for (let b = 0; b < 26; b++) {
    const code = String.fromCharCode(65 + a, 65 + b)
    const glyph = pairs.get(`${cmap.get(0x1f1e6 + a)} ${cmap.get(0x1f1e6 + b)}`)
    if (glyph === undefined || SKIP.has(code)) continue
    const layers = colorLayers(glyph)
    if (!layers) continue
    const raw = layers.map((layer) => ({
      color: layer.color,
      contours: contours(layer.glyph),
    }))
    const all = raw.flatMap((layer) => layer.contours.flat())
    const box = {
      x0: Math.min(...all.map((p) => p.x)),
      x1: Math.max(...all.map((p) => p.x)),
      y0: Math.min(...all.map((p) => p.y)),
      y1: Math.max(...all.map((p) => p.y)),
    }
    let bordered = false
    const shapes = raw.map((layer) => ({
      color: layer.color,
      contours:
        FIT[code] === 'contain'
          ? layer.contours
          : layer.contours
              .map((c) => squareCorners(c, box))
              .filter(Boolean)
              .map((c) => {
                const square = squareInnerCorners(c, box)
                if (square) bordered = true
                return square ?? c
              }),
    }))
    const fit = fitOf(code, shapes, box, bordered)
    if (!FIT[code]) evenBands(code, shapes, box, fit.crop)
    const edge = fit.extend * UNIT
    const place = (p) => {
      let x = p.x
      if (edge && Math.abs(x - box.x0) <= 1.5) x -= edge
      else if (edge && Math.abs(x - box.x1) <= 1.5) x += edge
      return {
        x: fit.x + ((x - box.x0) / UNIT + fit.extend) * fit.sx,
        y: fit.y + ((box.y1 - p.y) / UNIT) * fit.sy,
        on: p.on,
      }
    }
    // Neighbouring layers of one colour become one path.
    const merged = []
    for (const shape of shapes) {
      const placed = shape.contours.map((c) => c.map(place))
      if (merged.at(-1)?.color === shape.color)
        merged.at(-1).contours.push(...placed)
      else merged.push({ color: shape.color, contours: placed })
    }
    const body = merged
      .map(({ color, contours: list }) => {
        const d = pathData(list)
        return d ? `<path fill="${color}" d="${d}"/>` : ''
      })
      .join('')
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${body}</svg>\n`
    fs.writeFileSync(path.join(OUTPUT, `${code.toLowerCase()}.svg`), svg)
    bytes += svg.length
    codes.push(code)
  }

if (!process.argv[2]) {
  const rows = []
  for (let i = 0; i < codes.length; i += 20)
    rows.push(`    '${codes.slice(i, i + 20).join(' ')}',`)
  fs.writeFileSync(
    CODES_MODULE,
    [
      '// Generated by scripts/build-flags.mjs. Do not edit by hand.',
      '/** Countries with a flag in public/flags, as ISO 3166-1 codes. */',
      'export const FLAG_CODES: ReadonlySet<string> = new Set(',
      '  [',
      ...rows,
      '  ]',
      "    .join(' ')",
      "    .split(' '),",
      ')',
      '',
    ].join('\n'),
  )
}
console.log(`${codes.length} flags, ${bytes} bytes in ${OUTPUT}`)
