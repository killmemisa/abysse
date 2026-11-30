import { ORBITA_GEO } from './scene/geo-data.js'

export type CountryPoint = { code: string; lat: number; lon: number }

const FLAG = /[\u{1F1E6}-\u{1F1FF}]{2}/u
const REGIONAL_A = 0x1f1e6
const LOCALES: Record<string, string> = { jp: 'ja', zh: 'zh-CN', zhtw: 'zh-TW' }
const codes = Object.keys(ORBITA_GEO.countries)

export const localeOf = (language: string) => LOCALES[language] ?? language

export const DEFAULT_COUNTRY = 'RU'
/** The saved choice that places the user by their own address; also the default. */
export const AUTO_COUNTRY = 'auto'

/** Whether the globe places the user by their own address rather than a chosen country. */
export function followsAddress(choice: string | null | undefined) {
  return !choice || choice.toLowerCase() === AUTO_COUNTRY
}

/** Where a lookup puts an address: its city when the service gave coordinates. */
export function placePoint(
  place:
    | {
        country?: string | null
        latitude?: number | null
        longitude?: number | null
      }
    | null
    | undefined,
): CountryPoint | null {
  if (!place) return null
  const country = countryPoint(place.country?.toUpperCase())
  const { latitude, longitude } = place
  if (
    country &&
    typeof latitude === 'number' &&
    typeof longitude === 'number' &&
    Math.abs(latitude) <= 90 &&
    Math.abs(longitude) <= 180
  )
    return { code: country.code, lat: latitude, lon: longitude }
  return country
}

/** The marker point of a country the globe knows. */
export function countryPoint(
  code: string | null | undefined,
): CountryPoint | null {
  const country = code ? ORBITA_GEO.countries[code] : undefined
  return code && country ? { code, lat: country.lat, lon: country.lon } : null
}

/** Where the globe draws the user: the saved country, Russia until one is chosen. */
export function originCountry(code: string | null | undefined): CountryPoint {
  return (
    countryPoint(code?.toUpperCase()) ?? {
      code: DEFAULT_COUNTRY,
      ...ORBITA_GEO.countries[DEFAULT_COUNTRY],
    }
  )
}

/** Every country the globe can draw, by its name in the given language. */
export function countryOptions(language: string) {
  const locale = localeOf(language)
  return codes
    .map((code) => ({ code, name: countryName(code, language) }))
    .sort((a, b) => a.name.localeCompare(b.name, locale))
}

export function countryName(code: string, language: string) {
  try {
    return (
      new Intl.DisplayNames([localeOf(language)], { type: 'region' }).of(
        code,
      ) ?? code
    )
  } catch {
    return code
  }
}

let spelled: Array<[string, string]> | undefined
/** Country names in English and Russian, longest first, for names without a flag. */
function spelledNames() {
  if (spelled) return spelled
  const found = new Map<string, string>()
  for (const language of ['en', 'ru']) {
    const names = new Intl.DisplayNames([language], { type: 'region' })
    for (const code of codes) {
      const name = names.of(code)?.toLocaleLowerCase(language)
      if (name && name.length > 3 && !found.has(name)) found.set(name, code)
    }
  }
  for (const [code, aliases] of Object.entries(ALIASES))
    for (const alias of aliases) {
      const name = alias.toLocaleLowerCase('en')
      if (name.length > 3 && !found.has(name)) found.set(name, code)
    }
  spelled = [...found].sort((a, b) => b[0].length - a[0].length)
  return spelled
}

const LETTER = /\p{L}/u
// "DE · Berlin 2", "[HK] 01", "USA | 3": capitals that open the name and stand
// apart from what follows ("CN2" is a route, not China).
const OPENING_CODE = /^\P{L}*(\p{Lu}{2,3})(?![\p{L}\p{N}])/u
// Codes node names use for other things: AI, BitTorrent, Cloudflare, PlayStation,
// Shadowsocks, TV, WebSocket…
const NOT_A_PLACE = new Set(['AI', 'BT', 'CC', 'CF', 'IO', 'PS', 'SS', 'TV', 'WS'])
const known = new Map<string, string | null>()
/**
 * The country a subscription declares for a node in its name: a flag, the
 * country spelled out, or its code in capitals at the start. It is what the
 * provider wrote, not a measurement.
 */
export function declaredCountry(name: string): string | null {
  const cached = known.get(name)
  if (cached !== undefined) return cached
  let code: string | null = null
  const flag = name.match(FLAG)?.[0]
  if (flag) {
    const letters = [...flag]
      .map((symbol) =>
        String.fromCharCode(
          (symbol.codePointAt(0) ?? REGIONAL_A) - REGIONAL_A + 65,
        ),
      )
      .join('')
    if (letters in ORBITA_GEO.countries) code = letters
  }
  if (!code) {
    const lower = name.toLocaleLowerCase()
    const hit = spelledNames().find(([spelling]) => {
      const at = lower.indexOf(spelling)
      if (at < 0) return false
      const before = lower[at - 1]
      const after = lower[at + spelling.length]
      return !(before && LETTER.test(before)) && !(after && LETTER.test(after))
    })
    code = hit?.[1] ?? null
  }
  const opening = code ? undefined : name.match(OPENING_CODE)?.[1]
  if (opening && !NOT_A_PLACE.has(opening))
    code =
      opening in ORBITA_GEO.countries
        ? opening
        : (Object.keys(ALIASES).find((key) =>
            ALIASES[key].includes(opening),
          ) ?? null)
  known.set(name, code)
  return code
}

/** A node name without the flag the card already shows beside it. */
export function withoutFlag(name: string) {
  return (
    name
      .replace(FLAG, '')
      .replace(/^[\s|·\-–—:]+/u, '')
      .trim() || name
  )
}

// ICU's Russian names for these are long official forms.
const SHORT_NAMES: Record<string, Record<string, string>> = {
  ru: { US: 'США', KR: 'Южная Корея' },
}
// Spellings subscriptions use that ICU does not give in English or Russian.
const ALIASES: Record<string, readonly string[]> = {
  AE: ['UAE'],
  CZ: ['Czech Republic'],
  GB: ['UK', 'United Kingdom', 'Great Britain', 'England'],
  KR: ['Korea', 'South Korea'],
  NL: ['Holland'],
  RU: ['Russian Federation'],
  TR: ['Turkey'],
  US: ['USA', 'United States of America'],
}

const escapeRegExp = (text: string) =>
  text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * A node name for the interface: the declared country in the interface
 * language, then what is left of the name ("🇱🇻 Latvia | Riga-1" → "Латвия · Riga-1").
 * Names with no declared country stay as the subscription wrote them.
 */
export function nodeLabel(name: string, language: string) {
  const bare = withoutFlag(name)
  const code = declaredCountry(name)
  if (!code) return bare
  const spellings = [
    ...['en', 'ru'].map((spelling) =>
      new Intl.DisplayNames([spelling], { type: 'region' }).of(code),
    ),
    ...(ALIASES[code] ?? []),
  ]
    .filter((spelling): spelling is string => !!spelling)
    .sort((a, b) => b.length - a.length)
  const word = (spelling: string, flags: string) =>
    new RegExp(
      `(^|[^\\p{L}])${escapeRegExp(spelling)}(?=$|[^\\p{L}])`,
      flags,
    )
  let rest = bare
  for (const spelling of spellings) rest = rest.replace(word(spelling, 'iu'), '$1')
  // The bare code only in capitals: "IN" is a country, "in" is a word.
  rest = rest.replace(word(code, 'u'), '$1')
  rest = rest.replace(/^[\s|·\-–—:,/]+|[\s|·\-–—:,/]+$/gu, '').trim()
  const country =
    SHORT_NAMES[localeOf(language).split('-')[0]]?.[code] ??
    countryName(code, language)
  return rest ? `${country} · ${rest}` : country
}
