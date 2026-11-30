// Builds the local icon collection of the Connections screen.
//
//   node scripts/build-connection-icons.mjs --dashboard <checkout> --simple <checkout>
//   node scripts/build-connection-icons.mjs --check
//
// One picture per base icon of Dashboard Icons (the smallest of its SVG, PNG and WebP files), plus
// a few services it lacks, drawn from Simple Icons. Every picture is then packed into a small WebP:
// the cells show an icon at 22 to 36 points, a 512-pixel bitmap wastes memory there, and the web
// view keeps a whole document for each SVG it shows as a picture. Packing draws with Chromium
// through Playwright (NODE_PATH, CHROMIUM_PATH), as the browser tests do. The pictures go to
// src/public/connection-icons, which is not in the repository: it is a build input pinned by the
// digest in the index this script writes. `--check` verifies that input and the tables against
// the index.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..')
const OUT = path.join(ROOT, 'src/public/connection-icons')
const DATA = path.join(ROOT, 'src/components/connection/icons')
const INDEX = path.join(DATA, 'index.json')
const FORMATS = ['svg', 'png', 'webp']
const MIME = { svg: 'image/svg+xml', png: 'image/png', webp: 'image/webp' }
// The longest side of a packed picture: 36 points at 250 % scaling.
const PACKED_SIDE = 96
// Below this mean lightness of its visible pixels a logo is too dark for the dark interface.
const DARK_LOGO = 0.2

// Services Dashboard Icons has no picture for, mostly of the Russian segment: our name → Simple Icons slug.
const SUPPLEMENT = {
  'battle-net': 'battledotnet',
  vk: 'vk',
  odnoklassniki: 'odnoklassniki',
  'mail-ru': 'maildotru',
  kinopoisk: 'kinopoisk',
  habr: 'habr',
  kaspersky: 'kaspersky',
  qiwi: 'qiwi',
  livejournal: 'livejournal',
  'yandex-cloud': 'yandexcloud',
}

const sha256 = (data) => createHash('sha256').update(data).digest('hex')
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'))
const revision = (checkout) =>
  execFileSync('git', ['-C', checkout, 'rev-parse', 'HEAD'], {
    encoding: 'utf8',
  }).trim()

/** One digest for the whole folder: every file name with the hash of its bytes, in name order. */
function digestOf(directory) {
  const lines = fs
    .readdirSync(directory)
    .sort()
    .map((name) => `${sha256(fs.readFileSync(path.join(directory, name)))}  ${name}`)
  return { digest: sha256(lines.join('\n') + '\n'), files: lines.length }
}

function checkTables(index) {
  const known = new Set(index.icons)
  const problems = []
  for (const table of ['hosts', 'processes']) {
    for (const [key, icon] of Object.entries(readJson(path.join(DATA, `${table}.json`)))) {
      if (!known.has(icon)) problems.push(`${table}.json: ${key} → ${icon} is not in the collection`)
      if (key !== key.toLowerCase()) problems.push(`${table}.json: ${key} must be lower case`)
    }
  }
  return problems
}

function check() {
  const index = readJson(INDEX)
  const problems = checkTables(index)
  if (!fs.existsSync(OUT)) problems.push(`${OUT} is missing: build the collection first`)
  else {
    const { digest, files } = digestOf(OUT)
    if (digest !== index.digest) problems.push(`pictures differ from the index: ${files} files, digest ${digest}`)
  }
  if (problems.length) {
    console.error(problems.join('\n'))
    process.exit(1)
  }
  console.log(`connection icons: ${index.icons.length} pictures, ${index.bytes} bytes, digest ${index.digest}`)
}

/**
 * Draws each picture into a box of PACKED_SIDE and encodes it as WebP; returns name → bytes and
 * the variant packed. The interface is dark, so a logo drawn for light backgrounds (GitHub's
 * black cat) gets lost on it: when the usual picture comes out nearly black and Dashboard Icons
 * has a light-coloured variant, that one is packed instead. Coloured logos keep their colours.
 */
async function pack(pictures) {
  const { chromium } = createRequire(import.meta.url)('playwright')
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
  try {
    const page = await browser.newPage()
    const packed = new Map()
    const draw = ({ data, mime }) =>
      page.evaluate(
        async ({ source, type, side }) => {
          const bytes = Uint8Array.from(atob(source), (symbol) => symbol.charCodeAt(0))
          const address = URL.createObjectURL(new Blob([bytes], { type }))
          const image = new Image()
          image.src = address
          // A file the web view cannot read is not fatal: the icon may have another one.
          const readable = await image.decode().then(
            () => true,
            () => false,
          )
          if (!readable) return null
          // An SVG without a size of its own fills the box; a bitmap is never enlarged.
          const natural = Math.max(image.naturalWidth, image.naturalHeight)
          const scale = natural ? (type === 'image/svg+xml' ? side / natural : Math.min(1, side / natural)) : 0
          const width = scale ? Math.max(1, Math.round(image.naturalWidth * scale)) : side
          const height = scale ? Math.max(1, Math.round(image.naturalHeight * scale)) : side
          const canvas = new OffscreenCanvas(width, height)
          const context = canvas.getContext('2d')
          context.imageSmoothingQuality = 'high'
          context.drawImage(image, 0, 0, width, height)
          URL.revokeObjectURL(address)
          // An SVG that embeds foreign content cannot be read back from a canvas.
          const blob = await canvas.convertToBlob({ type: 'image/webp', quality: 0.92 }).catch(() => null)
          if (!blob) return null
          // How light the visible pixels are, 0 to 1, weighted by their opacity.
          const pixels = context.getImageData(0, 0, width, height).data
          let weight = 0
          let light = 0
          for (let at = 0; at < pixels.length; at += 4) {
            const alpha = pixels[at + 3] / 255
            if (alpha < 0.1) continue
            light += ((0.2126 * pixels[at] + 0.7152 * pixels[at + 1] + 0.0722 * pixels[at + 2]) / 255) * alpha
            weight += alpha
          }
          const result = new Uint8Array(await blob.arrayBuffer())
          let text = ''
          for (let at = 0; at < result.length; at += 0x8000)
            text += String.fromCharCode(...result.subarray(at, at + 0x8000))
          return { encoded: btoa(text), luminance: weight ? light / weight : 1 }
        },
        { source: data.toString('base64'), type: mime, side: PACKED_SIDE },
      )
    const replaced = []
    const lightened = []
    const drawn = async (name, picture) => {
      let result = await draw(picture)
      if (!result && picture.bitmap) {
        result = await draw(picture.bitmap)
        if (result) replaced.push(name)
      }
      return result
    }
    for (const { name, base, light } of pictures) {
      let result = await drawn(name, base)
      let source = base
      if (light && (!result || result.luminance < DARK_LOGO)) {
        const lighter = await drawn(name, light)
        if (lighter) {
          result = lighter
          source = light
          lightened.push(name)
        }
      }
      if (!result) throw new Error(`${name} could not be packed`)
      packed.set(name, { data: Buffer.from(result.encoded, 'base64'), source })
    }
    if (replaced.length) console.log(`packed from the bitmap, the SVG could not be read back: ${replaced.join(', ')}`)
    console.log(`light variants for dark logos: ${lightened.length}`)
    return packed
  } finally {
    await browser.close()
  }
}

async function build(dashboard, simple) {
  const metadata = readJson(path.join(dashboard, 'metadata.json'))
  const pictures = []
  const chosen = { svg: 0, png: 0, webp: 0 }
  let sourceBytes = 0
  // The files of one variant of an icon, ready to pack, or null when it has none.
  const picture = (variant) => {
    const candidates = FORMATS.map((format) => ({
      format,
      file: path.join(dashboard, format, `${variant}.${format}`),
    }))
      .filter(({ file }) => fs.existsSync(file))
      .map((candidate) => ({ ...candidate, size: fs.statSync(candidate.file).size }))
      .sort((a, b) => a.size - b.size)
    if (!candidates.length) return null
    const [smallest] = candidates
    // A bitmap is packed from the PNG when there is one: it has not been through a lossy encoder yet.
    const original =
      smallest.format === 'svg'
        ? smallest
        : (candidates.find((candidate) => candidate.format === 'png') ?? smallest)
    const bitmap = candidates.find((candidate) => candidate.format !== 'svg')
    return {
      smallest,
      data: fs.readFileSync(original.file),
      mime: MIME[original.format],
      // Stands in for an SVG the packer cannot read back.
      bitmap: original.format === 'svg' && bitmap && { data: fs.readFileSync(bitmap.file), mime: MIME[bitmap.format] },
    }
  }
  for (const name of Object.keys(metadata).sort()) {
    const base = picture(name)
    if (!base) throw new Error(`no picture for ${name}`)
    // Dashboard Icons names the light-coloured variant of a dark logo in `colors.light`.
    const light = metadata[name].colors?.light
    pictures.push({ name, base, light: light && light !== name ? picture(light) : null })
  }

  const brands = readJson(path.join(simple, 'data/simple-icons.json'))
  const added = []
  for (const [name, slug] of Object.entries(SUPPLEMENT)) {
    if (name in metadata) continue
    const source = fs.readFileSync(path.join(simple, 'icons', `${slug}.svg`), 'utf8')
    const title = source.match(/<title>([^<]+)<\/title>/)?.[1]
    const shape = source.match(/<path d="([^"]+)"\/>/)?.[1]
    const brand = brands.find((item) => item.title === title)
    if (!shape || !brand) throw new Error(`unexpected Simple Icons entry: ${slug}`)
    // The glyphs are single-colour; on the dark interface they sit on a tile of the brand colour.
    const picture = `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 24 24"><rect width="24" height="24" rx="5.5" fill="#${brand.hex}"/><path fill="#fff" transform="translate(4.2 4.2) scale(.65)" d="${shape}"/></svg>`
    pictures.push({ name, base: { data: Buffer.from(picture), mime: MIME.svg }, light: null })
    added.push(name)
  }

  // Packed before the old pictures go: a failure leaves the folder as it was.
  const packed = await pack(pictures)
  fs.rmSync(OUT, { recursive: true, force: true })
  fs.mkdirSync(OUT, { recursive: true })
  let bytes = 0
  for (const [name, { data, source }] of packed) {
    fs.writeFileSync(path.join(OUT, `${name}.webp`), data)
    bytes += data.length
    // One picture per icon as the source ships it; Simple Icons glyphs are drawn here.
    if (source.smallest) {
      chosen[source.smallest.format] += 1
      sourceBytes += source.smallest.size
    }
  }
  // Both licences travel with the pictures.
  fs.copyFileSync(path.join(dashboard, 'LICENSE'), path.join(OUT, 'DASHBOARD-ICONS-LICENSE.txt'))
  fs.copyFileSync(path.join(simple, 'LICENSE.md'), path.join(OUT, 'SIMPLE-ICONS-LICENSE.md'))

  const { digest } = digestOf(OUT)
  const index = {
    sources: {
      dashboardIcons: {
        repository: 'https://github.com/homarr-labs/dashboard-icons',
        revision: revision(dashboard),
        license: 'Apache-2.0',
        icons: Object.keys(metadata).length,
        // One picture per icon as the source ships it, before packing.
        chosen,
        bytes: sourceBytes,
      },
      simpleIcons: {
        repository: 'https://github.com/simple-icons/simple-icons',
        revision: revision(simple),
        license: 'CC0-1.0',
        icons: added,
      },
    },
    format: 'webp',
    side: PACKED_SIDE,
    bytes,
    digest,
    icons: pictures.map(({ name }) => name).sort(),
  }
  fs.writeFileSync(INDEX, JSON.stringify(index, null, 2) + '\n')
  const problems = checkTables(index)
  console.log(
    `connection icons: ${index.icons.length} pictures, ${sourceBytes} bytes at the source, ${bytes} bytes packed, digest ${digest}`,
  )
  if (problems.length) {
    console.error(problems.join('\n'))
    process.exit(1)
  }
}

const args = process.argv.slice(2)
const option = (name) => {
  const at = args.indexOf(name)
  return at >= 0 ? args[at + 1] : undefined
}
if (args.includes('--check')) check()
else if (option('--dashboard') && option('--simple')) await build(option('--dashboard'), option('--simple'))
else {
  console.error('usage: build-connection-icons.mjs --dashboard <checkout> --simple <checkout> | --check')
  process.exit(2)
}
