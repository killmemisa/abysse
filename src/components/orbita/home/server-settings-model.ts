import type { JsonValue } from '@/services/bindings'

/** A server as the core config writes it: top-level keys with JSON values. */
export type Server = Record<string, JsonValue>
export type ServerFields = Record<string, JsonValue>
type Path = readonly string[]

export const FINGERPRINT = 'client-fingerprint'
export const MLKEM = 'support-x25519mlkem768'
export const LABEL_LIMIT = 64
export const NETWORKS = ['tcp', 'ws', 'grpc', 'h2', 'http', 'xhttp'] as const
export type Network = (typeof NETWORKS)[number]
export const XHTTP_MODES = [
  'auto',
  'packet-up',
  'stream-up',
  'stream-one',
] as const
/** What current Reality servers accept: the fingerprints that carry the ML-KEM key share. */
export const REALITY_FINGERPRINTS = ['chrome', 'firefox', 'safari'] as const
/** One packet for the whole TLS hello and no ML-KEM key share; never for Reality. */
export const COMPATIBLE_FINGERPRINT = 'firefox120'

const isMap = (value: JsonValue | undefined): value is Server =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export const kindOf = (server: Server) =>
  typeof server.type === 'string' ? server.type.toLowerCase() : ''

/** Types whose TLS the person turns on and off; the others below always run TLS. */
export const switchesTls = (server: Server) =>
  ['vless', 'vmess'].includes(kindOf(server))
export const alwaysTls = (server: Server) =>
  ['trojan', 'anytls', 'hysteria2', 'tuic'].includes(kindOf(server))
/** Types that carry their stream over one of the networks. */
export const hasNetwork = (server: Server) =>
  ['vless', 'vmess', 'trojan'].includes(kindOf(server))
export const isReality = (server: Server) => isMap(server['reality-opts'])

/** The secrets a type connects with; TUIC v5 has both, v4 a token instead. */
export function secretKeys(server: Server): ('uuid' | 'password')[] {
  const kind = kindOf(server)
  if (kind === 'vless' || kind === 'vmess') return ['uuid']
  if (kind === 'tuic')
    return 'token' in server && !('password' in server) ? [] : ['uuid', 'password']
  return ['trojan', 'hysteria2', 'anytls', 'ss'].includes(kind) ? ['password'] : []
}
/** The servers whose TLS hello Mihomo shapes after a browser. */
export const takesFingerprint = (server: Server) =>
  ['trojan', 'anytls'].includes(kindOf(server)) ||
  (switchesTls(server) && (server.tls === true || isReality(server)))
/** The key that names the TLS server: vless and vmess say servername, the others sni. */
export const sniKey = (server: Server) =>
  switchesTls(server) ? 'servername' : 'sni'
export const networkOf = (server: Server): string =>
  typeof server.network === 'string' ? server.network : 'tcp'

/** Equal as JSON, whatever order the keys of a map come in. */
export function same(
  a: JsonValue | undefined,
  b: JsonValue | undefined,
): boolean {
  if (a === b) return true
  if (a === undefined || b === undefined || a === null || b === null)
    return false
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length)
      return false
    return a.every((item, index) => same(item, b[index]))
  }
  if (isMap(a) && isMap(b)) {
    const keys = Object.keys(a)
    if (keys.length !== Object.keys(b).length) return false
    return keys.every((key) => key in b && same(a[key], b[key]))
  }
  return false
}

/** The server as the person wants it: the subscription's, with the edit's keys on top. */
export function applyFields(base: Server, fields?: ServerFields): Server {
  const server = { ...base }
  for (const [key, value] of Object.entries(fields ?? {})) {
    if (key === 'name') continue
    if (value === null) delete server[key]
    else server[key] = value
  }
  return server
}

/**
 * What the edit keeps: every top-level key whose wanted value differs from the
 * subscription's, whole; a key the person took away is null. The name never changes.
 */
export function editFields(base: Server, wanted: Server): ServerFields {
  const fields: ServerFields = {}
  for (const key of new Set([...Object.keys(base), ...Object.keys(wanted)])) {
    if (key === 'name' || same(base[key], wanted[key])) continue
    fields[key] = key in wanted ? wanted[key] : null
  }
  return fields
}

export function valueAt(server: Server, path: Path): JsonValue | undefined {
  let value: JsonValue | undefined = server
  for (const key of path) {
    if (!isMap(value)) return undefined
    value = value[key]
  }
  return value
}

const empty = (value: JsonValue | undefined) =>
  value === undefined ||
  value === '' ||
  (Array.isArray(value) && value.length === 0) ||
  (isMap(value) && Object.keys(value).length === 0)

/**
 * Puts one value inside the server and keeps everything else of the maps on its way:
 * headers, early data and the rest of an options map stay as they were. An empty value
 * takes the key away, and a map left empty goes with it.
 */
export function withValue(
  server: Server,
  path: Path,
  value: JsonValue | undefined,
  /** An empty text stays as typed: the field is cleared, not the option taken away. */
  keepEmpty = false,
): Server {
  const [key, ...rest] = path
  const next = { ...server }
  if (rest.length === 0) {
    if (keepEmpty && value === '') next[key] = ''
    else if (empty(value)) delete next[key]
    else next[key] = value as JsonValue
    return next
  }
  const inner = withValue(
    isMap(server[key]) ? server[key] : {},
    rest,
    value,
    keepEmpty,
  )
  if (empty(inner)) delete next[key]
  else next[key] = inner
  return next
}

/**
 * Puts the subscription's own value back as it was, an empty text, list or map included; a
 * value it never had goes, and a map left empty by that goes with it.
 */
export function withExact(
  server: Server,
  path: Path,
  value: JsonValue | undefined,
): Server {
  const [key, ...rest] = path
  const next = { ...server }
  if (rest.length === 0) {
    if (value === undefined) delete next[key]
    else next[key] = value
    return next
  }
  const inner = withExact(isMap(server[key]) ? server[key] : {}, rest, value)
  if (value === undefined && Object.keys(inner).length === 0) delete next[key]
  else next[key] = inner
  return next
}

/** The subscription's values at these top-level keys: what a hidden row holds is no edit. */
export function withBase(server: Server, base: Server, keys: readonly string[]) {
  const next = { ...server }
  for (const key of keys) {
    if (key in base) next[key] = base[key]
    else delete next[key]
  }
  return next
}

const OPTIONS: Record<string, string> = {
  ws: 'ws-opts',
  grpc: 'grpc-opts',
  h2: 'h2-opts',
  http: 'http-opts',
  xhttp: 'xhttp-opts',
}

/** Another network: the options of the others go back to the subscription's. */
export function withNetwork(server: Server, base: Server, network: string): Server {
  const next = withValue(
    server,
    ['network'],
    network === 'tcp' && valueAt(base, ['network']) === undefined ? undefined : network,
  )
  return withBase(
    next,
    base,
    Object.entries(OPTIONS)
      .filter(([name]) => name !== network)
      .map(([, key]) => key),
  )
}

/** The first item of a list option (http-opts path and Host are lists); the rest stay. */
export function firstAt(server: Server, path: Path) {
  const value = valueAt(server, path)
  if (Array.isArray(value)) return typeof value[0] === 'string' ? value[0] : ''
  return typeof value === 'string' ? value : ''
}

/** A cleared first item keeps its place: the second never moves up into it. */
export function withFirst(server: Server, path: Path, text: string): Server {
  const value = valueAt(server, path)
  const rest = Array.isArray(value) ? value.slice(1) : []
  return withValue(server, path, text || rest.length ? [text, ...rest] : [])
}

/** A list typed as words separated by commas. */
export const listText = (value: JsonValue | undefined) =>
  Array.isArray(value)
    ? value.filter((item) => typeof item === 'string').join(', ')
    : typeof value === 'string'
      ? value
      : ''
export const parseList = (text: string) =>
  text
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)

export const text = (value: JsonValue | undefined) =>
  typeof value === 'string' || typeof value === 'number' ? String(value) : ''

/**
 * A switch the subscription may leave out: off is how the core reads a missing key, so
 * turning it off where the subscription never set it leaves no edit behind.
 */
export function withSwitch(
  server: Server,
  base: Server,
  path: Path,
  on: boolean,
): Server {
  if (!on && valueAt(base, path) === undefined)
    return withValue(server, path, undefined)
  const [key, ...rest] = path
  if (rest.length === 0) return { ...server, [key]: on }
  return { ...server, [key]: withSwitch(isMap(server[key]) ? server[key] : {}, isMap(base[key]) ? base[key] : {}, rest, on) }
}

export type FieldProblem =
  | 'serverRequired'
  | 'serverSpaces'
  | 'portRange'
  | 'networkUnknown'
  | 'sniSpaces'
  | 'labelLong'
  | 'publicKeyRequired'
  | 'certPin'
  | 'fingerprintReality'
  | 'uuidRequired'
  | 'passwordRequired'

export type CheckedField =
  | 'label'
  | 'server'
  | 'port'
  | 'network'
  | 'sni'
  | 'publicKey'
  | 'certPin'
  | 'fingerprint'
  | 'uuid'
  | 'password'

/** Characters as the backend counts them: code points, not UTF-16 units. */
export const labelLength = (label: string) => [...label.trim()].length

/**
 * What the core would refuse, found before asking it, by the field that holds it. Only what
 * the person changed is checked, as the backend checks only the edit: a subscription's own
 * odd value (a port range instead of a port, a network the form does not know) never stops
 * a save.
 */
export function problems(
  base: Server,
  wanted: Server,
  label: string,
  portText: string,
): Partial<Record<CheckedField, FieldProblem>> {
  const found: Partial<Record<CheckedField, FieldProblem>> = {}
  const changed = (path: Path) => !same(valueAt(base, path), valueAt(wanted, path))
  if (labelLength(label) > LABEL_LIMIT) found.label = 'labelLong'
  if (changed(['server'])) {
    const address = text(wanted.server)
    if (!address.trim()) found.server = 'serverRequired'
    else if (/\s/.test(address)) found.server = 'serverSpaces'
  }
  const portEntered = portText.trim()
  if (portEntered || base.port !== undefined) {
    const port = Number(portEntered)
    if (
      (changed(['port']) || portEntered !== text(base.port)) &&
      (!/^\d+$/.test(portEntered) || port < 1 || port > 65535)
    )
      found.port = 'portRange'
  }
  if (
    changed(['network']) &&
    hasNetwork(wanted) &&
    !(NETWORKS as readonly string[]).includes(networkOf(wanted))
  )
    found.network = 'networkUnknown'
  const sni = sniKey(wanted)
  if (changed([sni]) && /\s/.test(text(wanted[sni])))
    found.sni = 'sniSpaces'
  const key = ['reality-opts', 'public-key'] as const
  if (changed(key) && isMap(wanted['reality-opts']) && !text(valueAt(wanted, key)).trim())
    found.publicKey = 'publicKeyRequired'
  for (const key of secretKeys(wanted))
    if (changed([key]) && !text(wanted[key]).trim())
      found[key] = key === 'uuid' ? 'uuidRequired' : 'passwordRequired'
  const pin = text(wanted.fingerprint).trim()
  if (changed(['fingerprint']) && pin && !validPin(pin)) found.certPin = 'certPin'
  // Firefox 120 has no ML-KEM key share, which current Reality servers require.
  if (
    isReality(wanted) &&
    wanted[FINGERPRINT] === COMPATIBLE_FINGERPRINT &&
    (changed([FINGERPRINT]) || changed(['reality-opts']))
  )
    found.fingerprint = 'fingerprintReality'
  // Only what the form shows can stop a save: a problem nobody can see would block it in silence.
  const shown = shownChecks(wanted)
  for (const field of Object.keys(found) as CheckedField[])
    if (!shown.has(field)) delete found[field]
  return found
}

/** The checked rows the form shows for this server. */
export function shownChecks(server: Server): Set<CheckedField> {
  const security = securityOf(server)
  const tls = securityChoices(server).length > 0 && security !== 'none'
  const shown = new Set<CheckedField>(['label', 'server', 'port'])
  for (const key of secretKeys(server)) shown.add(key)
  if (hasNetwork(server)) shown.add('network')
  if (tls) shown.add('sni')
  if (tls && takesFingerprint(server)) shown.add('fingerprint')
  if (tls && security !== 'reality') shown.add('certPin')
  if (security === 'reality') shown.add('publicKey')
  return shown
}

/** The Reality options an edit would save without the key the backend and the core need. */
export const realityKeyMissing = (fields: ServerFields) =>
  isMap(fields['reality-opts']) &&
  !text(valueAt(fields, ['reality-opts', 'public-key'])).trim()

/** VLESS's own encryption (not the transport's): with it Vision runs without TLS. */
export const vlessEncrypted = (server: Server) => {
  const encryption = text(server.encryption).trim().toLowerCase()
  return encryption !== '' && encryption !== 'none'
}

/** Vision needs TLS, Reality or VLESS's own encryption: without them every connection fails. */
export const visionAllowed = (server: Server) =>
  securityOf(server) !== 'none' || vlessEncrypted(server)

/** Mihomo reads every xtls-rprx-vision… flow (-udp443 among them) as Vision. */
export const isVision = (flow: JsonValue | undefined) =>
  text(flow).trim().toLowerCase().startsWith('xtls-rprx-vision')

/** A certificate's SHA-256: 64 hex digits, alone or as colon-separated pairs. */
export const validPin = (pin: string) =>
  /^[0-9a-f]{64}$/i.test(pin) || /^([0-9a-f]{2}:){31}[0-9a-f]{2}$/i.test(pin)

export type Security = 'none' | 'tls' | 'reality'

export const securityOf = (server: Server): Security =>
  isReality(server)
    ? 'reality'
    : alwaysTls(server) || server.tls === true
      ? 'tls'
      : 'none'

/**
 * What a type can run over: vless and vmess also bare, trojan only over TLS or Reality,
 * hysteria2, tuic and anytls only over TLS, the rest none of it.
 */
export function securityChoices(server: Server): Security[] {
  if (switchesTls(server)) return ['none', 'tls', 'reality']
  if (kindOf(server) === 'trojan') return ['tls', 'reality']
  return alwaysTls(server) ? ['tls'] : []
}

/**
 * None: no TLS and no Reality. TLS: TLS without Reality. Reality: TLS with Reality options,
 * the subscription's when it had them, else an empty key the form asks for.
 */
export function withSecurity(
  server: Server,
  base: Server,
  security: Security,
  /** The flow none took away, to bring back on leaving it; none when the person chose a flow since. */
  flowBack?: JsonValue,
): Server {
  const certificate = ['skip-cert-verify', 'fingerprint', 'name-cert-verify', 'ech-opts']
  let next = withBase(
    server,
    base,
    security === 'none'
      ? [sniKey(server), 'alpn', FINGERPRINT, ...certificate]
      : security === 'reality'
        ? certificate
        : [],
  )
  if (
    security === 'none' &&
    kindOf(server) === 'vless' &&
    !vlessEncrypted(server) &&
    isVision(server.flow)
  )
    next = withValue(next, ['flow'], undefined)
  // Leaving none brings back the flow none took away, unless the person chose one since.
  if (
    flowBack !== undefined &&
    security !== 'none' &&
    securityOf(server) === 'none' &&
    server.flow === undefined
  )
    next = withValue(next, ['flow'], flowBack)
  if (switchesTls(server))
    next = withSwitch(next, base, ['tls'], security !== 'none')
  if (security !== 'reality') return withValue(next, ['reality-opts'], undefined)
  const own = isMap(server['reality-opts'])
    ? server['reality-opts']
    : isMap(base['reality-opts'])
      ? base['reality-opts']
      : { 'public-key': '' }
  return { ...next, 'reality-opts': own }
}

/**
 * Back to the subscription's encryption: what the rows it hides held goes back too. Back to none,
 * the flow is the subscription's own, even a Vision it cannot run: a way back adds no edit.
 */
export function withSecurityOf(server: Server, base: Server, flowBack?: JsonValue): Server {
  const target = securityOf(base)
  let back = withSecurity(server, base, target, flowBack)
  back = withExact(withExact(back, ['tls'], base.tls), ['reality-opts'], base['reality-opts'])
  return target === 'none' ? withExact(back, ['flow'], base.flow) : back
}

/** Back to the subscription's network, the other networks' options with it. */
export function withNetworkOf(server: Server, base: Server): Server {
  return withExact(withNetwork(server, base, networkOf(base)), ['network'], base.network)
}

const XHTTP_OWN = ['path', 'host', 'mode']

/** The xhttp options the form has no row for: headers, padding, XMUX and the rest. */
export function xhttpExtraOf(server: Server): Server {
  const options = server['xhttp-opts']
  if (!isMap(options)) return {}
  return Object.fromEntries(
    Object.entries(options).filter(([key]) => !XHTTP_OWN.includes(key)),
  )
}

/** The extra options in place of the old ones; path, host and mode stay as they are. */
export function withXhttpExtra(server: Server, extra: Server): Server {
  const options = isMap(server['xhttp-opts']) ? server['xhttp-opts'] : {}
  const own = Object.fromEntries(
    Object.entries(options).filter(([key]) => XHTTP_OWN.includes(key)),
  )
  const next = { ...own, ...extra }
  return withValue(
    server,
    ['xhttp-opts'],
    Object.keys(next).length ? next : undefined,
  )
}

/** The field a refusal of the backend names, read from its English text. */
export function refusedField(detail: string) {
  const text = detail.toLowerCase()
  if (text.includes('server name cannot change')) return 'yaml'
  if (text.startsWith('port')) return 'port'
  if (text.startsWith('servername') || text.startsWith('sni')) return 'sni'
  if (text.startsWith('server ')) return 'server'
  if (text.includes('network')) return 'network'
  if (text.includes('public key')) return 'publicKey'
  if (text.includes('fingerprint') || text.includes('reality server'))
    return 'fingerprint'
  if (text.includes('name is longer')) return 'label'
  if (text.startsWith('alpn')) return 'alpn'
  return null
}

/** A one-line field as it is kept: without spaces at its ends, an empty one taken away. */
export const typedText = (value: string, keepEmpty = false) =>
  value.trim() || (keepEmpty ? '' : undefined)

/**
 * The keys the edit keeps. A fingerprint the person picked stays even when it equals the
 * subscription's: it then holds against one chosen for the whole subscription. Without a
 * pick the key never goes, and the subscription's choice reaches the server.
 */
export function fieldsToSave(
  base: Server,
  wanted: Server,
  explicitFingerprint: boolean,
): ServerFields {
  const fields = editFields(base, wanted)
  delete fields[FINGERPRINT]
  if (explicitFingerprint) fields[FINGERPRINT] = wanted[FINGERPRINT] ?? null
  return fields
}

/**
 * The server as the YAML tab shows it: the fingerprint line only when it is the person's
 * own pick, since a missing line means «as in the subscription».
 */
export function yamlServer(wanted: Server, explicitFingerprint: boolean): Server {
  if (explicitFingerprint) return wanted
  const { [FINGERPRINT]: _, ...rest } = wanted
  return rest
}

/**
 * Back from YAML the text decides: a fingerprint line is the person's pick, even one that
 * equals the subscription's, and no line is the default, never a removal.
 */
export function fromYaml(parsed: Server, base: Server) {
  const explicitFingerprint = FINGERPRINT in parsed
  return {
    wanted: explicitFingerprint
      ? parsed
      : withValue(parsed, [FINGERPRINT], base[FINGERPRINT]),
    explicitFingerprint,
  }
}

/** Empty items of lists go on saving; a list left empty goes with its key, maps likewise. */
export function withoutEmptyItems(server: Server): Server {
  const clean = (value: JsonValue): JsonValue | undefined => {
    if (Array.isArray(value)) {
      const items = value.filter((item) => item !== '')
      return items.length || !value.length ? items : undefined
    }
    if (isMap(value)) {
      const next: Server = {}
      for (const [key, inner] of Object.entries(value)) {
        const kept = clean(inner)
        if (kept !== undefined) next[key] = kept
      }
      return Object.keys(next).length || !Object.keys(value).length
        ? next
        : undefined
    }
    return value
  }
  return (clean(server) ?? {}) as Server
}
