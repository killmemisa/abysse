// Builds src/components/orbita/scene/geo-data.js: compact coastlines and the shapes and
// marker points of every country, for the Orbita globe.
// Source: world-atlas 2.0.2, countries-50m.json (Natural Earth, public domain).
// Run: node scripts/build-orbita-geo.mjs <path to countries-50m.json>   (Node only, no packages)
import fs from 'node:fs'
import path from 'node:path'

const [atlasPath] = process.argv.slice(2)
if (!atlasPath) {
  console.error('usage: build-orbita-geo.mjs <countries-50m.json>')
  process.exit(2)
}
const ROOT = path.resolve(import.meta.dirname, '..')
const OUTPUT = path.join(ROOT, 'src/components/orbita/scene/geo-data.js')
const atlas = JSON.parse(fs.readFileSync(atlasPath, 'utf8'))
const [sx, sy] = atlas.transform.scale
const [tx, ty] = atlas.transform.translate

const arcs = atlas.arcs.map((arc) => {
  let x = 0
  let y = 0
  return arc.map(([dx, dy]) => {
    x += dx
    y += dy
    return [x * sx + tx, y * sy + ty]
  })
})

function ringFromArcs(indices) {
  const ring = []
  for (const index of indices) {
    const source = index >= 0 ? arcs[index] : arcs[~index].slice().reverse()
    for (let i = ring.length ? 1 : 0; i < source.length; i++) ring.push(source[i])
  }
  return ring
}

// Rings that cross the antimeridian are unwrapped so they stay continuous (the map is
// drawn three times with ±360° offsets). Circumpolar rings (Antarctica) keep their raw
// longitudes and close along the pole edge instead of across the map.
function fixAntimeridian(ring) {
  let offset = 0
  const unwrapped = ring.map(([lon, lat], i) => {
    if (i) {
      const d = lon - ring[i - 1][0]
      if (d > 180) offset -= 360
      else if (d < -180) offset += 360
    }
    return [lon + offset, lat]
  })
  if (offset === 0) return unwrapped
  const out = []
  ring.forEach(([lon, lat], i) => {
    if (i) {
      const [plon, plat] = ring[i - 1]
      if (Math.abs(lon - plon) > 180) {
        const pole = plat < 0 ? -90 : 90
        out.push([plon, pole], [lon, pole])
      }
    }
    out.push([lon, lat])
  })
  return out
}
const ring = (indices) => fixAntimeridian(ringFromArcs(indices))

function polygonsOf(geometry) {
  if (geometry.type === 'Polygon') return [geometry.arcs.map(ring)]
  if (geometry.type === 'MultiPolygon')
    return geometry.arcs.map((poly) => poly.map(ring))
  return []
}

// Ramer–Douglas–Peucker in degrees.
function simplify(points, tolerance) {
  if (points.length < 5) return points
  const keep = new Uint8Array(points.length)
  keep[0] = keep[points.length - 1] = 1
  const stack = [[0, points.length - 1]]
  const t2 = tolerance * tolerance
  while (stack.length) {
    const [a, b] = stack.pop()
    const [ax, ay] = points[a]
    const [bx, by] = points[b]
    const dx = bx - ax
    const dy = by - ay
    const len2 = dx * dx + dy * dy
    let best = -1
    let bestD = t2
    for (let i = a + 1; i < b; i++) {
      const [px, py] = points[i]
      let d
      if (len2 === 0) d = (px - ax) ** 2 + (py - ay) ** 2
      else {
        const t = Math.max(
          0,
          Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2),
        )
        d = (px - ax - t * dx) ** 2 + (py - ay - t * dy) ** 2
      }
      if (d > bestD) {
        bestD = d
        best = i
      }
    }
    if (best > 0) {
      keep[best] = 1
      stack.push([a, best], [best, b])
    }
  }
  return points.filter((_, i) => keep[i])
}

const Q = 40 // units per degree
const ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
function varint(value, out) {
  let v = value < 0 ? -value * 2 - 1 : value * 2 // zigzag
  do {
    let chunk = v & 31
    v = Math.floor(v / 32)
    if (v > 0) chunk |= 32
    out.push(ALPHABET[chunk])
  } while (v > 0)
}

function encodeRings(rings, tolerance) {
  const out = []
  for (const source of rings) {
    const simple = simplify(source, tolerance)
    let minX = Infinity
    let maxX = -Infinity
    let minY = Infinity
    let maxY = -Infinity
    for (const [x, y] of simple) {
      minX = Math.min(minX, x)
      maxX = Math.max(maxX, x)
      minY = Math.min(minY, y)
      maxY = Math.max(maxY, y)
    }
    if (simple.length < 4 || (maxX - minX < 0.06 && maxY - minY < 0.06))
      continue
    const q = []
    for (const [lon, lat] of simple) {
      const x = Math.round((lon + 180) * Q)
      const y = Math.round((90 - lat) * Q)
      const last = q[q.length - 1]
      if (!last || last[0] !== x || last[1] !== y) q.push([x, y])
    }
    if (q.length < 4) continue
    varint(q.length, out)
    let px = 0
    let py = 0
    for (const [x, y] of q) {
      varint(x - px, out)
      varint(y - py, out)
      px = x
      py = y
    }
  }
  return out.join('')
}

const toRad = Math.PI / 180
function angularDistance(lat1, lon1, lat2, lon2) {
  const a =
    Math.sin(((lat2 - lat1) * toRad) / 2) ** 2 +
    Math.cos(lat1 * toRad) *
      Math.cos(lat2 * toRad) *
      Math.sin(((lon2 - lon1) * toRad) / 2) ** 2
  return (2 * Math.asin(Math.min(1, Math.sqrt(a)))) / toRad
}

function ringArea(points) {
  const mean = points.reduce((sum, point) => sum + point[1], 0) / points.length
  const k = Math.cos((mean * Math.PI) / 180)
  let area = 0
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [x1, y1] = points[j]
    const [x2, y2] = points[i]
    area += x1 * k * y2 - x2 * k * y1
  }
  return Math.abs(area) / 2
}

function inside(points, x, y) {
  let hit = false
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [xi, yi] = points[i]
    const [xj, yj] = points[j]
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi)
      hit = !hit
  }
  return hit
}

function edgeDistance(points, x, y) {
  let best = Infinity
  const k = Math.cos((y * Math.PI) / 180)
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const ax = (points[j][0] - x) * k
    const ay = points[j][1] - y
    const bx = (points[i][0] - x) * k
    const by = points[i][1] - y
    const dx = bx - ax
    const dy = by - ay
    const len2 = dx * dx + dy * dy
    const t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy))
  }
  return best
}

// The point of the outer ring farthest from its edge: always inside the country,
// unlike a centroid of a curved or scattered one.
function visualCentre(points) {
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  for (const [x, y] of points) {
    minX = Math.min(minX, x)
    maxX = Math.max(maxX, x)
    minY = Math.min(minY, y)
    maxY = Math.max(maxY, y)
  }
  let best = [(minX + maxX) / 2, (minY + maxY) / 2]
  let bestD = -1
  let span = Math.max(maxX - minX, maxY - minY)
  let [cx, cy] = best
  for (let pass = 0; pass < 3; pass++) {
    const steps = 28
    for (let i = 0; i <= steps; i++) {
      for (let j = 0; j <= steps; j++) {
        const x = cx - span / 2 + (span * i) / steps
        const y = cy - span / 2 + (span * j) / steps
        if (!inside(points, x, y)) continue
        const d = edgeDistance(points, x, y)
        if (d > bestD) {
          bestD = d
          best = [x, y]
        }
      }
    }
    ;[cx, cy] = best
    span /= 7
  }
  return best
}

// Names world-atlas spells differently from the CLDR English region names.
const ALIASES = {
  Vatican: 'VA', 'Marshall Is.': 'MH', 'N. Mariana Is.': 'MP', 'U.S. Virgin Is.': 'VI',
  'United States of America': 'US', 'S. Geo. and the Is.': 'GS', 'Br. Indian Ocean Ter.': 'IO',
  'Saint Helena': 'SH', 'Pitcairn Is.': 'PN', 'Falkland Is.': 'FK', 'Cayman Is.': 'KY',
  'British Virgin Is.': 'VG', 'Turks and Caicos Is.': 'TC', Turkey: 'TR', 'Trinidad and Tobago': 'TT',
  eSwatini: 'SZ', 'S. Sudan': 'SS', 'Solomon Is.': 'SB', 'São Tomé and Principe': 'ST',
  'St. Vin. and Gren.': 'VC', 'Saint Lucia': 'LC', 'St. Kitts and Nevis': 'KN', 'Cook Is.': 'CK',
  'W. Sahara': 'EH', Macedonia: 'MK', Palestine: 'PS', 'St. Pierre and Miquelon': 'PM',
  'Wallis and Futuna Is.': 'WF', 'St-Martin': 'MF', 'St-Barthélemy': 'BL', 'Fr. Polynesia': 'PF',
  'Fr. S. Antarctic Lands': 'TF', Åland: 'AX', 'Eq. Guinea': 'GQ', 'Dominican Rep.': 'DO',
  'Faeroe Is.': 'FO', "Côte d'Ivoire": 'CI', 'Dem. Rep. Congo': 'CD', Congo: 'CG', Macao: 'MO',
  'Hong Kong': 'HK', 'Central African Rep.': 'CF', 'Cabo Verde': 'CV', Myanmar: 'MM',
  'Bosnia and Herz.': 'BA', 'Heard I. and McDonald Is.': 'HM', 'Antigua and Barb.': 'AG',
}
// Shapes without an ISO 3166-1 code of their own.
const UNCODED = new Set([
  'Somaliland', 'N. Cyprus', 'Indian Ocean Ter.', 'Ashmore and Cartier Is.', 'Siachen Glacier',
])
// Marker points and reach (degrees) accepted with the mockup, plus countries whose
// users and servers sit far from the middle of the largest landmass.
const PLACED = {
  FI: [62.4, 25.6, 20], SE: [60.6, 15.4, 20], NL: [52.2, 5.5, 10], DE: [51.0, 10.4, 12],
  PL: [52.0, 19.3, 12], GB: [53.4, -1.8, 14], FR: [46.6, 2.4, 14], CH: [46.8, 8.2, 8],
  TR: [39.0, 35.0, 16], AE: [24.0, 54.3, 10], KZ: [48.2, 67.4, 25], US: [39.4, -98.2, 75],
  JP: [36.6, 138.4, 20], SG: [1.35, 103.82, 5], LV: [56.9, 24.6, 8],
  RU: [55.75, 37.62, 170], CA: [50.5, -97.0, 75], AU: [-27.0, 134.0, 40],
}

const names = new Intl.DisplayNames(['en'], { type: 'region' })
const byName = new Map()
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
for (const a of LETTERS) {
  for (const b of LETTERS) {
    const code = a + b
    // Retired codes (DD, VD, YD) carry the name of the country that replaced them.
    if (new Intl.Locale(`und-${code}`).region !== code) continue
    const name = names.of(code)
    if (name && name !== code && !byName.has(name)) byName.set(name, code)
  }
}

const land = encodeRings(
  polygonsOf(atlas.objects.land.geometries[0]).flat(),
  0.022,
)
const countries = {}
const unknown = []
for (const geometry of atlas.objects.countries.geometries) {
  const name = geometry.properties.name
  if (UNCODED.has(name)) continue
  const code = ALIASES[name] ?? byName.get(name)
  if (!code) {
    unknown.push(name)
    continue
  }
  const polygons = polygonsOf(geometry)
  if (!polygons.length) continue
  const largest = polygons.reduce((a, b) =>
    ringArea(a[0]) >= ringArea(b[0]) ? a : b,
  )
  let lat
  let lon
  let reach
  if (PLACED[code]) {
    ;[lat, lon, reach] = PLACED[code]
  } else {
    const [x, y] = visualCentre(largest[0])
    lon = Math.round(x * 100) / 100
    lat = Math.round(y * 100) / 100
    const radius = Math.max(
      ...largest[0].map(([px, py]) => angularDistance(lat, lon, py, px)),
    )
    reach = Math.max(6, Math.min(60, radius * 1.6))
  }
  // Territories far from the marker would draw an outline nobody is looking at.
  const near = polygons.filter((polygon) =>
    polygon[0].some(([px, py]) => angularDistance(lat, lon, py, px) <= reach),
  )
  const data = encodeRings(near.flat(), 0.03)
  if (!data) continue
  const wrapped = Math.round((((lon + 540) % 360) - 180) * 100) / 100
  countries[code] = { lat, lon: wrapped, data }
}
if (unknown.length)
  throw new Error(`No ISO code for: ${unknown.join(', ')}`)

const sorted = Object.fromEntries(
  Object.entries(countries).sort(([a], [b]) => a.localeCompare(b)),
)
const body = [
  '// Generated by scripts/build-orbita-geo.mjs from world-atlas 2.0.2 countries-50m',
  '// (Natural Earth, public domain). Do not edit by hand.',
  '// Coastlines and country shapes, quantized to 1/40°, zigzag varint in base64 characters.',
  `export const ORBITA_GEO = ${JSON.stringify({ q: Q, alphabet: ALPHABET, land, countries: sorted })}`,
  '',
].join('\n')
fs.mkdirSync(path.dirname(OUTPUT), { recursive: true })
fs.writeFileSync(OUTPUT, body)
console.log(
  `${Object.keys(sorted).length} countries, land ${land.length} chars, file ${(body.length / 1024).toFixed(0)} KB`,
)
