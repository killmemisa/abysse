import type { JsonValue } from '@/services/bindings'

import {
  FINGERPRINT,
  MLKEM,
  kindOf,
  securityOf,
  type Server,
} from './server-settings-model'

/**
 * Share links as Mihomo's converter reads them back and as Xray's share standard names them.
 * What a link cannot say stays out of it.
 */
export type ShareProblem = 'type' | 'missing' | 'vmessReality' | 'trojanReality' | 'ssPlugin'
export type Share = { link: string } | { problem: ShareProblem }

type Pairs = [string, string | undefined][]

const isMap = (value: JsonValue | undefined): value is Server =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const mapOf = (value: JsonValue | undefined): Server => (isMap(value) ? value : {})
const word = (value: JsonValue | undefined) =>
  typeof value === 'string' ? value : typeof value === 'number' ? String(value) : ''
const words = (value: JsonValue | undefined) =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string' && item !== '')
    : typeof value === 'string' && value
      ? [value]
      : []
const flag = (value: JsonValue | undefined) => (value === true ? '1' : undefined)

const query = (pairs: Pairs) => {
  const kept = pairs.filter(
    (pair): pair is [string, string] => pair[1] !== undefined && pair[1] !== '',
  )
  return kept.length
    ? '?' +
        kept
          .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
          .join('&')
    : ''
}

const hostOf = (server: Server) => {
  const host = word(server.server)
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host
}
const address = (server: Server) => `${hostOf(server)}:${word(server.port)}`
const fragment = (name: string) => (name ? `#${encodeURIComponent(name)}` : '')

function base64(text: string, urlSafe = false) {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  const plain = btoa(binary)
  return urlSafe
    ? plain.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
    : plain
}

// Mihomo's names for the xhttp options and the ones the link's `extra` JSON carries.
const EXTRA: [string, string, 'text' | 'number' | 'bool' | 'true' | 'map'][] = [
  ['headers', 'headers', 'map'],
  ['no-grpc-header', 'noGRPCHeader', 'true'],
  ['x-padding-bytes', 'xPaddingBytes', 'text'],
  ['x-padding-obfs-mode', 'xPaddingObfsMode', 'bool'],
  ['x-padding-key', 'xPaddingKey', 'text'],
  ['x-padding-header', 'xPaddingHeader', 'text'],
  ['x-padding-placement', 'xPaddingPlacement', 'text'],
  ['x-padding-method', 'xPaddingMethod', 'text'],
  ['uplink-http-method', 'uplinkHTTPMethod', 'text'],
  ['session-placement', 'sessionPlacement', 'text'],
  ['session-key', 'sessionKey', 'text'],
  ['session-table', 'sessionIDTable', 'text'],
  ['session-length', 'sessionIDLength', 'text'],
  ['seq-placement', 'seqPlacement', 'text'],
  ['seq-key', 'seqKey', 'text'],
  ['uplink-data-placement', 'uplinkDataPlacement', 'text'],
  ['uplink-data-key', 'uplinkDataKey', 'text'],
  ['uplink-chunk-size', 'uplinkChunkSize', 'number'],
  ['sc-max-each-post-bytes', 'scMaxEachPostBytes', 'number'],
  ['sc-min-posts-interval-ms', 'scMinPostsIntervalMs', 'number'],
]
const XMUX: [string, string][] = [
  ['max-connections', 'maxConnections'],
  ['max-concurrency', 'maxConcurrency'],
  ['c-max-reuse-times', 'cMaxReuseTimes'],
  ['h-max-request-times', 'hMaxRequestTimes'],
  ['h-max-reusable-secs', 'hMaxReusableSecs'],
]

/** A number stays a number; a range the converter cannot read as one stays text for Xray. */
const numeric = (value: JsonValue | undefined) =>
  typeof value === 'number'
    ? value
    : /^\d+$/.test(word(value))
      ? Number(word(value))
      : word(value) || undefined

function xmuxOf(reuse: Server) {
  const xmux: Server = {}
  for (const [key, name] of XMUX) {
    const value = reuse[key]
    if (typeof value === 'number' || (typeof value === 'string' && value))
      xmux[name] = value
  }
  const keepAlive = numeric(reuse['h-keep-alive-period'])
  if (typeof keepAlive === 'number') xmux.hKeepAlivePeriod = keepAlive
  return Object.keys(xmux).length ? xmux : undefined
}

function downloadOf(settings: Server) {
  const security = isMap(settings['reality-opts'])
    ? 'reality'
    : settings.tls === true
      ? 'tls'
      : 'none'
  const download: Server = { network: 'xhttp', security }
  if (word(settings.server)) download.address = word(settings.server)
  const port = numeric(settings.port)
  if (typeof port === 'number') download.port = port
  if (security !== 'none') {
    const tls: Server = {}
    if (word(settings.servername)) tls.serverName = word(settings.servername)
    if (word(settings[FINGERPRINT])) tls.fingerprint = word(settings[FINGERPRINT])
    if (words(settings.alpn).length) tls.alpn = words(settings.alpn)
    if (settings['skip-cert-verify'] === true) tls.allowInsecure = true
    if (Object.keys(tls).length) download.tlsSettings = tls
  }
  if (security === 'reality') {
    const reality = mapOf(settings['reality-opts'])
    const tls = mapOf(download.tlsSettings)
    download.realitySettings = {
      publicKey: word(reality['public-key']),
      shortId: word(reality['short-id']),
      ...(tls.serverName ? { serverName: tls.serverName } : {}),
      ...(tls.fingerprint ? { fingerprint: tls.fingerprint } : {}),
    }
  }
  const xhttp: Server = {}
  if (word(settings.path)) xhttp.path = word(settings.path)
  if (word(settings.host)) xhttp.host = word(settings.host)
  if (Object.keys(mapOf(settings.headers)).length) xhttp.headers = mapOf(settings.headers)
  const xmux = xmuxOf(mapOf(settings['reuse-settings']))
  if (xmux) xhttp.extra = { xmux }
  if (Object.keys(xhttp).length) download.xhttpSettings = xhttp
  return download
}

/** The xhttp options beyond path, host and mode, as the link's `extra` JSON. */
export function xhttpExtraJson(options: Server): string | undefined {
  const extra: Server = {}
  for (const [key, name, kind] of EXTRA) {
    const value = options[key]
    if (kind === 'map') {
      if (Object.keys(mapOf(value)).length) extra[name] = mapOf(value)
    } else if (kind === 'true') {
      if (value === true) extra[name] = true
    } else if (kind === 'bool') {
      if (typeof value === 'boolean') extra[name] = value
    } else if (kind === 'number') {
      const number = numeric(value)
      if (number !== undefined) extra[name] = number
    } else if (word(value)) extra[name] = word(value)
  }
  const xmux = xmuxOf(mapOf(options['reuse-settings']))
  if (xmux) extra.xmux = xmux
  if (isMap(options['download-settings']))
    extra.downloadSettings = downloadOf(options['download-settings'])
  return Object.keys(extra).length ? JSON.stringify(extra) : undefined
}

/** The stream of vless and trojan links: `type` and what that network needs. */
function transport(server: Server): Pairs {
  const network = word(server.network) || 'tcp'
  if (network === 'ws') {
    const ws = mapOf(server['ws-opts'])
    const upgrade = ws['v2ray-http-upgrade'] === true
    const early = word(ws['max-early-data'])
    return [
      ['type', upgrade ? 'httpupgrade' : 'ws'],
      ['host', word(mapOf(ws.headers).Host)],
      ['path', word(ws.path)],
      ...((!upgrade && early
        ? [
            ['ed', early],
            ['eh', word(ws['early-data-header-name'])],
          ]
        : []) as Pairs),
    ]
  }
  if (network === 'grpc')
    return [
      ['type', 'grpc'],
      ['serviceName', word(mapOf(server['grpc-opts'])['grpc-service-name'])],
    ]
  if (network === 'h2') {
    const h2 = mapOf(server['h2-opts'])
    return [
      ['type', 'http'],
      ['host', words(h2.host)[0]],
      ['path', word(h2.path)],
    ]
  }
  if (network === 'http') {
    const http = mapOf(server['http-opts'])
    return [
      ['type', 'tcp'],
      ['headerType', 'http'],
      ['host', words(mapOf(http.headers).Host)[0]],
      ['path', words(http.path)[0]],
      ['method', word(http.method)],
    ]
  }
  if (network === 'xhttp') {
    const xhttp = mapOf(server['xhttp-opts'])
    return [
      ['type', 'xhttp'],
      ['host', word(xhttp.host)],
      ['path', word(xhttp.path)],
      ['mode', word(xhttp.mode)],
      ['extra', xhttpExtraJson(xhttp)],
    ]
  }
  return [['type', network]]
}

/** TLS and Reality as vless and trojan links say them. */
function security(server: Server, sni: string): Pairs {
  const kind = securityOf(server)
  if (kind === 'none') return []
  const reality = mapOf(server['reality-opts'])
  const mlkem = reality[MLKEM]
  return [
    ['security', kind],
    ['sni', word(server[sni])],
    ['fp', word(server[FINGERPRINT])],
    ['alpn', words(server.alpn).join(',')],
    ['pcs', kind === 'tls' ? word(server.fingerprint) : undefined],
    ...((kind === 'reality'
      ? [
          ['pbk', word(reality['public-key'])],
          ['sid', word(reality['short-id'])],
          [MLKEM, typeof mlkem === 'boolean' ? String(mlkem) : undefined],
        ]
      : []) as Pairs),
  ]
}

function vless(server: Server, name: string): Share {
  const uuid = word(server.uuid)
  if (!uuid) return { problem: 'missing' }
  const packet =
    server['packet-encoding'] === 'packetaddr' || server['packet-addr'] === true
      ? 'packet'
      : server['packet-encoding'] === 'xudp' || server.xudp === true
        ? 'xudp'
        : undefined
  return {
    link: `vless://${encodeURIComponent(uuid)}@${address(server)}${query([
      ...transport(server),
      ['encryption', word(server.encryption) || 'none'],
      ['flow', word(server.flow)],
      ...security(server, 'servername'),
      ['packetEncoding', packet],
    ])}${fragment(name)}`,
  }
}

function vmess(server: Server, name: string): Share {
  const uuid = word(server.uuid)
  if (!uuid) return { problem: 'missing' }
  const kind = securityOf(server)
  if (kind === 'reality') return { problem: 'vmessReality' }
  const network = word(server.network) || 'tcp'
  const ws = mapOf(server['ws-opts'])
  const h2 = mapOf(server['h2-opts'])
  const http = mapOf(server['http-opts'])
  const xhttp = mapOf(server['xhttp-opts'])
  const stream: Record<string, string> =
    network === 'ws'
      ? {
          net: ws['v2ray-http-upgrade'] === true ? 'httpupgrade' : 'ws',
          host: word(mapOf(ws.headers).Host),
          path: word(ws.path),
        }
      : network === 'grpc'
        ? {
            net: 'grpc',
            path: word(mapOf(server['grpc-opts'])['grpc-service-name']),
          }
        : network === 'h2'
          ? { net: 'h2', host: words(h2.host)[0] ?? '', path: word(h2.path) }
          : network === 'http'
            ? {
                net: 'tcp',
                type: 'http',
                host: words(mapOf(http.headers).Host)[0] ?? '',
                path: words(http.path)[0] ?? '',
              }
            : network === 'xhttp'
              ? { net: 'xhttp', host: word(xhttp.host), path: word(xhttp.path) }
              : { net: network }
  const json: Record<string, string> = {
    v: '2',
    ps: name,
    add: word(server.server),
    port: word(server.port),
    id: uuid,
    aid: word(server.alterId) || '0',
    scy: word(server.cipher) || 'auto',
    type: 'none',
    ...stream,
    tls: kind === 'tls' ? 'tls' : '',
    ...(kind === 'tls'
      ? {
          sni: word(server.servername),
          alpn: words(server.alpn).join(','),
          fp: word(server[FINGERPRINT]),
        }
      : {}),
  }
  for (const key of ['host', 'path', 'sni', 'alpn', 'fp'])
    if (json[key] === '') delete json[key]
  return { link: `vmess://${base64(JSON.stringify(json))}` }
}

function trojan(server: Server, name: string): Share {
  const password = word(server.password)
  if (!password) return { problem: 'missing' }
  // Mihomo's import reads no security, pbk or sid for trojan: the server would come back as
  // plain TLS and never connect.
  if (securityOf(server) === 'reality') return { problem: 'trojanReality' }
  return {
    link: `trojan://${encodeURIComponent(password)}@${address(server)}${query([
      ...transport(server),
      ...security(server, 'sni'),
      ['allowInsecure', flag(server['skip-cert-verify'])],
    ])}${fragment(name)}`,
  }
}

function hysteria2(server: Server, name: string): Share {
  const password = word(server.password)
  if (!password) return { problem: 'missing' }
  // Several ports stand in the host part, as Hysteria's own links write them.
  const ports = word(server.ports).replace(/\//g, ',').replace(/\s/g, '')
  const main = word(server.port)
  // Mihomo cuts the hop ports off the host part only where it has no ']': an IPv6 host keeps
  // its main port alone.
  const hops = /^\d+(-\d+)?(,\d+(-\d+)?)*$/.test(ports) && !hostOf(server).includes(']')
  const port = !hops
    ? main || ports.split(/[,-]/)[0]
    : main && ports.split(',')[0] !== main
      ? `${main},${ports}`
      : ports
  if (!port) return { problem: 'missing' }
  return {
    link: `hysteria2://${encodeURIComponent(password)}@${hostOf(server)}:${port}/${query([
      ['sni', word(server.sni)],
      ['insecure', flag(server['skip-cert-verify'])],
      ['obfs', word(server.obfs)],
      ['obfs-password', word(server.obfs) ? word(server['obfs-password']) : undefined],
      ['pinSHA256', word(server.fingerprint)],
      ['alpn', words(server.alpn).join(',')],
      ['up', word(server.up)],
      ['down', word(server.down)],
    ])}${fragment(name)}`,
  }
}

function tuic(server: Server, name: string): Share {
  const uuid = word(server.uuid)
  const password = word(server.password)
  const token = word(server.token)
  const user =
    uuid && password
      ? `${encodeURIComponent(uuid)}:${encodeURIComponent(password)}`
      : token
        ? encodeURIComponent(token)
        : ''
  if (!user) return { problem: 'missing' }
  return {
    link: `tuic://${user}@${address(server)}${query([
      ['congestion_control', word(server['congestion-controller'])],
      ['alpn', words(server.alpn).join(',')],
      ['sni', word(server.sni)],
      ['disable_sni', flag(server['disable-sni'])],
      ['udp_relay_mode', word(server['udp-relay-mode'])],
      ['allow_insecure', flag(server['skip-cert-verify'])],
    ])}${fragment(name)}`,
  }
}

function anytls(server: Server, name: string): Share {
  const password = word(server.password)
  if (!password) return { problem: 'missing' }
  return {
    link: `anytls://${encodeURIComponent(password)}@${address(server)}/${query([
      ['sni', word(server.sni)],
      ['insecure', flag(server['skip-cert-verify'])],
      ['hpkp', word(server.fingerprint)],
    ])}${fragment(name)}`,
  }
}

const sip003 = (value: string) => value.replace(/[\\;=]/g, (char) => `\\${char}`)

function shadowsocks(server: Server, name: string): Share {
  const method = word(server.cipher)
  const password = word(server.password)
  if (!method || !password) return { problem: 'missing' }
  let plugin: string | undefined
  if (server.plugin !== undefined) {
    const options = mapOf(server['plugin-opts'])
    if (server.plugin === 'obfs')
      plugin = [
        'obfs-local',
        `obfs=${sip003(word(options.mode) || 'http')}`,
        ...(word(options.host) ? [`obfs-host=${sip003(word(options.host))}`] : []),
      ].join(';')
    else if (server.plugin === 'v2ray-plugin')
      plugin = [
        'v2ray-plugin',
        `mode=${sip003(word(options.mode) || 'websocket')}`,
        ...(word(options.host) ? [`host=${sip003(word(options.host))}`] : []),
        ...(word(options.path) ? [`path=${sip003(word(options.path))}`] : []),
        ...(options.tls === true ? ['tls'] : []),
      ].join(';')
    else return { problem: 'ssPlugin' }
  }
  return {
    link: `ss://${base64(`${method}:${password}`, true)}@${address(server)}${
      plugin ? `/${query([['plugin', plugin]])}` : ''
    }${fragment(name)}`,
  }
}

const LINKS: Record<string, (server: Server, name: string) => Share> = {
  vless,
  vmess,
  trojan,
  hysteria2,
  hy2: hysteria2,
  tuic,
  anytls,
  ss: shadowsocks,
}

/** The server as a share link under the name the interface shows. */
export function shareLink(server: Server, name: string): Share {
  const make = LINKS[kindOf(server)]
  if (!make) return { problem: 'type' }
  const kind = kindOf(server)
  if (!word(server.server)) return { problem: 'missing' }
  // Hysteria 2 may give its ports instead of one port.
  if (!word(server.port) && kind !== 'hysteria2' && kind !== 'hy2')
    return { problem: 'missing' }
  return make(server, name)
}
