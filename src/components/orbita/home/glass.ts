// Displacement maps for the liquid glass of the Orbita home screen, as in the
// accepted mockup: the map bends whatever is behind the element.
//
// The page sends every map's pixels with each frame it draws, so the maps are
// small and the filter stretches them over the element. A field goes on past
// the element's rim, where the element is clipped, so the texels astride the
// rim do not blend it towards nothing. With no refraction (the default) a map
// bends nothing, and the filters hold one neutral texel instead.
//
// Every feImage holds a picture at all times: in Chromium one without a
// picture stands for the backdrop itself, so a merge would take the backdrop
// as the map and reach past the element's edge (a blur after the filter then
// sees more than the element).
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x))

export type GlassMap = { url: string; scale: number }

function paint(
  width: number,
  height: number,
  pixel: (i: number, j: number) => [number, number, number],
) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  if (!context) return ''
  const image = context.createImageData(width, height)
  for (let j = 0; j < height; j++) {
    for (let i = 0; i < width; i++) {
      const [r, g, b] = pixel(i, j)
      const o = (j * width + i) * 4
      image.data[o] = r
      image.data[o + 1] = g
      image.data[o + 2] = b
      image.data[o + 3] = 255
    }
  }
  context.putImageData(image, 0, 0)
  return canvas.toDataURL()
}

let neutral: string | undefined
/** One texel that bends nothing and masks no rim, stretched over the element. */
export function neutralMap() {
  neutral ??= paint(1, 1, () => [128, 128, 0])
  return neutral
}

let lens: GlassMap | undefined
/** The connect button: a little magnified in the middle, stretched along the bezel. */
export function lensMap(): GlassMap {
  if (lens) return lens
  const S = 150
  const N = 64
  const R = S / 2
  const maxD = 18
  // Radius seen through the glass (in lens radii) for a displayed radius r.
  const profile = (r: number) => {
    const M = 1.1
    const r0 = 0.6
    const k = 1 / M - 0.26
    if (r <= r0) return r / M
    const t = (r - r0) / (1 - r0)
    return r0 / M + (1 - r0) * (t / M - (k * t * t) / 2)
  }
  const rim = profile(1) - 1
  const url = paint(N, N, (i, j) => {
    const x = ((i + 0.5) / N) * 2 - 1
    const y = ((j + 0.5) / N) * 2 - 1
    const r = Math.hypot(x, y)
    const k = r > 1 ? rim / r : r > 1e-6 ? (profile(r) - r) / r : 0
    return [
      Math.round(128 + 127 * clamp((x * k * R) / maxD, -1, 1)),
      Math.round(128 + 127 * clamp((y * k * R) / maxD, -1, 1)),
      128,
    ]
  })
  lens = { url, scale: (maxD * 255) / 127 }
  return lens
}

export type GlassPiece = {
  x: number
  y: number
  width: number
  height: number
  url: string
}
/** A slab's map in pieces over a flat middle (see `GlassMapPieces`). */
export type GlassTiles = {
  pieces: GlassPiece[]
  flat: string
  middle: { x: number; y: number; width: number; height: number }
  scale: number
}

/** How far a piece reaches past where the next takes over. */
const PAD = 2

/**
 * A flat slab whose rounded edge bends what is behind it. With `mask`, blue
 * says how crisp the rim is: fully over the outer `crisp` share of the bezel.
 *
 * Only the corners vary both ways: along a straight edge the field depends on
 * the distance from that edge alone, so an edge is one texel long and the
 * middle is flat. A piece's border can fall inside a device pixel, where it
 * blends with what lies under it, so the pieces overlap by PAD with the same
 * values there.
 */
export function edgeGlassTiles(
  w: number,
  h: number,
  radius: number,
  {
    scale: S = 1,
    bezel = 14,
    pull = 6.2,
    maxD = 8,
    mask = false,
    crisp = 0,
  } = {},
): GlassTiles {
  const B = Math.min(bezel, h / 2 - 1)
  const D0 = Math.min(pull, B * 0.45)
  const cx = w / 2
  const cy = h / 2
  const hw = w / 2 - radius
  const hh = h / 2 - radius
  const at = (px: number, py: number): [number, number, number] => {
    const sx = px >= cx ? 1 : -1
    const sy = py >= cy ? 1 : -1
    const qx = Math.abs(px - cx) - hw
    const qy = Math.abs(py - cy) - hh
    let dist: number
    let nx: number
    let ny: number
    if (qx > 0 && qy > 0) {
      const l = Math.hypot(qx, qy)
      dist = radius - l
      nx = (-sx * qx) / l
      ny = (-sy * qy) / l
    } else if (qx > qy) {
      dist = radius - qx
      nx = -sx
      ny = 0
    } else {
      dist = radius - qy
      nx = 0
      ny = -sy
    }
    let ox = 0
    let oy = 0
    let m = 0
    if (dist < B) {
      const t = 1 - Math.max(dist, 0) / B
      const k = D0 * t * t
      const s = clamp(t / Math.max(1 - crisp, 0.01), 0, 1)
      ox = nx * k
      oy = ny * k
      m = s * s * (3 - 2 * s)
    }
    return [
      Math.round(128 + 127 * clamp(ox / maxD, -1, 1)),
      Math.round(128 + 127 * clamp(oy / maxD, -1, 1)),
      mask ? Math.round(255 * m) : 128,
    ]
  }
  const piece = (
    x: number,
    y: number,
    width: number,
    height: number,
    N = Math.max(1, Math.round(width * S)),
    M = Math.max(1, Math.round(height * S)),
  ): GlassPiece => ({
    x,
    y,
    width,
    height,
    url: paint(N, M, (i, j) =>
      at(x + ((i + 0.5) * width) / N, y + ((j + 0.5) * height) / M),
    ),
  })
  // Past `depth` from an edge the field is flat; past `start` along it, the
  // field across the edge no longer turns towards a corner.
  const depth = Math.ceil(B) + PAD
  const start = Math.ceil(Math.max(radius, depth))
  const corner = start + PAD
  const [r, g, b] = at(cx, cy)
  const flat = `rgb(${r}, ${g}, ${b})`
  // The flat middle stays off the element's edge: an edge pixel the element
  // covers only in part would blend the pieces with it.
  const inset = Math.max(0, Math.min(Math.ceil(B), w / 2 - 1, h / 2 - 1))
  const middle = {
    x: inset,
    y: inset,
    width: w - 2 * inset,
    height: h - 2 * inset,
  }
  const scale = (maxD * 255) / 127
  if (2 * corner > w || 2 * corner > h)
    return { pieces: [piece(0, 0, w, h)], flat, middle, scale }
  const long = w - 2 * start
  const tall = h - 2 * start
  return {
    pieces: [
      piece(start, 0, long, depth, 1),
      piece(start, h - depth, long, depth, 1),
      piece(0, start, depth, tall, undefined, 1),
      piece(w - depth, start, depth, tall, undefined, 1),
      piece(0, 0, corner, corner),
      piece(w - corner, 0, corner, corner),
      piece(0, h - corner, corner, corner),
      piece(w - corner, h - corner, corner, corner),
    ],
    flat,
    middle,
    scale,
  }
}

/**
 * Lays a slab's map into a filter that holds `GlassMapPieces`, at a size;
 * with no refraction, the neutral texel over all of it. Pieces the map does
 * not use repeat its first one.
 */
export function fillGlassFilter(
  filter: SVGFilterElement,
  w: number,
  h: number,
  map: GlassTiles | null,
  refract: number,
) {
  filter.setAttribute('width', String(w))
  filter.setAttribute('height', String(h))
  const flood = filter.querySelector('feFlood')
  const middle = map?.middle ?? { x: 0, y: 0, width: w, height: h }
  flood?.setAttribute('x', String(middle.x))
  flood?.setAttribute('y', String(middle.y))
  flood?.setAttribute('width', String(middle.width))
  flood?.setAttribute('height', String(middle.height))
  flood?.setAttribute('flood-color', map?.flat ?? 'rgb(128, 128, 0)')
  const pieces = map?.pieces ?? [
    { x: 0, y: 0, width: w, height: h, url: neutralMap() },
  ]
  filter.querySelectorAll('feImage').forEach((image, n) => {
    const piece = pieces[n] ?? pieces[0]
    image.setAttribute('x', String(piece.x))
    image.setAttribute('y', String(piece.y))
    image.setAttribute('width', String(piece.width))
    image.setAttribute('height', String(piece.height))
    image.setAttribute('href', piece.url)
  })
  filter
    .querySelector('feDisplacementMap')
    ?.setAttribute('scale', ((map?.scale ?? 0) * refract).toFixed(2))
}
