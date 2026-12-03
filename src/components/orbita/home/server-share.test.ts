import { expect, test } from 'vitest'

import type { Server } from './server-settings-model'
import { shareLink } from './server-share'

const linkOf = (server: Server, name = 'Name') => {
  const shared = shareLink(server, name)
  if (!('link' in shared)) throw new Error(`no link: ${shared.problem}`)
  return shared.link
}
const paramsOf = (link: string) =>
  Object.fromEntries(new URL(link).searchParams.entries())
const vmessOf = (link: string) => {
  const bytes = Uint8Array.from(atob(link.slice('vmess://'.length)), (char) =>
    char.charCodeAt(0),
  )
  return JSON.parse(new TextDecoder().decode(bytes))
}

test('vless over Reality and xhttp carries the key, the extra options and the name', () => {
  const name = 'Латвия · Riga 1 #a'
  const link = linkOf(
    {
      name: 'subscription name',
      type: 'vless',
      server: 'lv.example.net',
      port: 443,
      uuid: '00000000-0000-4000-8000-000000000001',
      flow: 'xtls-rprx-vision',
      network: 'xhttp',
      tls: true,
      servername: 'www.example.com',
      'client-fingerprint': 'firefox',
      'reality-opts': {
        'public-key': 'cHVibGlj',
        'short-id': '6ba85179',
        'support-x25519mlkem768': true,
      },
      'xhttp-opts': {
        path: '/x h',
        host: 'h.example.net',
        mode: 'stream-one',
        headers: { 'User-Agent': 'UA' },
        'no-grpc-header': true,
        'x-padding-bytes': '100-1000',
        'sc-max-each-post-bytes': '1000000',
        'session-length': 12,
        'reuse-settings': { 'max-connections': '16-32', 'h-keep-alive-period': 30 },
        'download-settings': {
          server: 'dl.example.net',
          port: 8443,
          tls: true,
          servername: 'dl.example.net',
          'client-fingerprint': 'chrome',
          'reality-opts': { 'public-key': 'ZG93bg', 'short-id': 'ab' },
          path: '/dl',
          host: 'dl.example.net',
        },
      },
    },
    name,
  )
  const url = new URL(link)
  expect(url.protocol).toBe('vless:')
  expect(url.username).toBe('00000000-0000-4000-8000-000000000001')
  expect(url.hostname).toBe('lv.example.net')
  expect(url.port).toBe('443')
  const { extra, ...params } = paramsOf(link)
  expect(params).toEqual({
    type: 'xhttp',
    host: 'h.example.net',
    path: '/x h',
    mode: 'stream-one',
    encryption: 'none',
    flow: 'xtls-rprx-vision',
    security: 'reality',
    sni: 'www.example.com',
    fp: 'firefox',
    pbk: 'cHVibGlj',
    sid: '6ba85179',
    'support-x25519mlkem768': 'true',
  })
  expect(JSON.parse(extra)).toEqual({
    headers: { 'User-Agent': 'UA' },
    noGRPCHeader: true,
    xPaddingBytes: '100-1000',
    sessionIDLength: '12',
    scMaxEachPostBytes: 1000000,
    xmux: { maxConnections: '16-32', hKeepAlivePeriod: 30 },
    downloadSettings: {
      network: 'xhttp',
      security: 'reality',
      address: 'dl.example.net',
      port: 8443,
      tlsSettings: { serverName: 'dl.example.net', fingerprint: 'chrome' },
      realitySettings: {
        publicKey: 'ZG93bg',
        shortId: 'ab',
        serverName: 'dl.example.net',
        fingerprint: 'chrome',
      },
      xhttpSettings: { path: '/dl', host: 'dl.example.net' },
    },
  })
  // The name and the path are escaped, a hash in the name included.
  expect(link).toContain('path=%2Fx%20h')
  expect(link.endsWith('#' + encodeURIComponent(name))).toBe(true)
  expect(decodeURIComponent(url.hash.slice(1))).toBe(name)
})

test('vless over TLS and ws carries the pinned certificate and early data', () => {
  const link = linkOf({
    type: 'vless',
    server: 'de.example.net',
    port: 443,
    uuid: 'u',
    network: 'ws',
    tls: true,
    servername: 'de.example.net',
    'client-fingerprint': 'chrome',
    alpn: ['h2', 'http/1.1'],
    fingerprint: 'ab'.repeat(32),
    'skip-cert-verify': true,
    'ws-opts': {
      path: '/ws?x=1',
      headers: { Host: 'cdn.example.net', 'User-Agent': 'UA' },
      'max-early-data': 2048,
      'early-data-header-name': 'Sec-WebSocket-Protocol',
    },
  })
  expect(paramsOf(link)).toEqual({
    type: 'ws',
    host: 'cdn.example.net',
    path: '/ws?x=1',
    ed: '2048',
    eh: 'Sec-WebSocket-Protocol',
    encryption: 'none',
    security: 'tls',
    sni: 'de.example.net',
    fp: 'chrome',
    alpn: 'h2,http/1.1',
    pcs: 'ab'.repeat(32),
  })
  expect(link).toContain('path=%2Fws%3Fx%3D1')
})

test('vless without TLS over gRPC, h2 and HTTP says only its stream', () => {
  const plain: Server = { type: 'vless', server: '2001:db8::1', port: 80, uuid: 'u' }
  const grpc = linkOf({ ...plain, network: 'grpc', 'grpc-opts': { 'grpc-service-name': 'tun' } })
  expect(grpc.startsWith('vless://u@[2001:db8::1]:80?')).toBe(true)
  expect(paramsOf(grpc)).toEqual({ type: 'grpc', serviceName: 'tun', encryption: 'none' })
  expect(
    paramsOf(linkOf({ ...plain, network: 'h2', 'h2-opts': { host: ['a.net', 'b.net'], path: '/h' } })),
  ).toEqual({ type: 'http', host: 'a.net', path: '/h', encryption: 'none' })
  expect(
    paramsOf(
      linkOf({
        ...plain,
        network: 'http',
        'http-opts': { method: 'GET', path: ['/a', '/b'], headers: { Host: ['h.net'] } },
      }),
    ),
  ).toEqual({
    type: 'tcp',
    headerType: 'http',
    host: 'h.net',
    path: '/a',
    method: 'GET',
    encryption: 'none',
  })
  expect(paramsOf(linkOf(plain))).toEqual({ type: 'tcp', encryption: 'none' })
})

test('vmess is base64 JSON with the name inside; Reality has no vmess link', () => {
  const server: Server = {
    type: 'vmess',
    server: 'reserve.example.net',
    port: 443,
    uuid: 'u',
    alterId: 0,
    cipher: 'auto',
    network: 'ws',
    tls: true,
    servername: 'reserve.example.net',
    alpn: ['h2'],
    'ws-opts': { path: '/v', headers: { Host: 'cdn.example.net' } },
  }
  expect(vmessOf(linkOf(server, 'Резерв · 1'))).toEqual({
    v: '2',
    ps: 'Резерв · 1',
    add: 'reserve.example.net',
    port: '443',
    id: 'u',
    aid: '0',
    scy: 'auto',
    type: 'none',
    net: 'ws',
    host: 'cdn.example.net',
    path: '/v',
    tls: 'tls',
    sni: 'reserve.example.net',
    alpn: 'h2',
  })
  expect(
    vmessOf(linkOf({ ...server, tls: false, network: 'grpc', 'grpc-opts': { 'grpc-service-name': 'g' } })),
  ).toMatchObject({ net: 'grpc', path: 'g', tls: '' })
  expect(shareLink({ ...server, 'reality-opts': { 'public-key': 'k' } }, 'x')).toEqual({
    problem: 'vmessReality',
  })
})

test('trojan escapes its password and says TLS or Reality the Xray way', () => {
  const ws = linkOf(
    {
      type: 'trojan',
      server: 'de2.example.net',
      port: 443,
      password: 'p@ss:w/1',
      sni: 'de2.example.net',
      'skip-cert-verify': true,
      network: 'ws',
      'ws-opts': { path: '/tr', headers: { Host: 'cdn.example.net' } },
    },
    'Berlin 2',
  )
  expect(ws.startsWith('trojan://p%40ss%3Aw%2F1@de2.example.net:443?')).toBe(true)
  expect(decodeURIComponent(new URL(ws).username)).toBe('p@ss:w/1')
  expect(paramsOf(ws)).toEqual({
    type: 'ws',
    host: 'cdn.example.net',
    path: '/tr',
    security: 'tls',
    sni: 'de2.example.net',
    allowInsecure: '1',
  })
  expect(ws.endsWith('#Berlin%202')).toBe(true)
  // Mihomo's import reads no Reality from a trojan link: it would come back as plain TLS.
  expect(
    shareLink(
      {
        type: 'trojan',
        server: 't.example.net',
        port: 443,
        password: 'p',
        'reality-opts': { 'public-key': 'k', 'short-id': 's' },
      },
      'x',
    ),
  ).toEqual({ problem: 'trojanReality' })
})

test('hysteria2 puts its ports in the host part, its own port first, and carries obfuscation', () => {
  const server: Server = {
    type: 'hysteria2',
    server: 'us.example.net',
    port: 443,
    ports: '20000-30000',
    password: 'pass word',
    obfs: 'salamander',
    'obfs-password': 'o',
    sni: 'us.example.net',
    alpn: ['h3'],
    fingerprint: 'cd'.repeat(32),
    'skip-cert-verify': true,
  }
  const link = linkOf(server, 'США')
  // Mihomo cuts the ports off before parsing and takes the first as the port.
  expect(link.startsWith('hysteria2://pass%20word@us.example.net:443,20000-30000/?')).toBe(true)
  expect(
    linkOf({ ...server, ports: '443,20000-30000' }).startsWith(
      'hysteria2://pass%20word@us.example.net:443,20000-30000/?',
    ),
  ).toBe(true)
  expect(paramsOf(link.replace(':443,20000-30000', ':1'))).toEqual({
    sni: 'us.example.net',
    insecure: '1',
    obfs: 'salamander',
    'obfs-password': 'o',
    pinSHA256: 'cd'.repeat(32),
    alpn: 'h3',
  })
  expect(link.endsWith('#' + encodeURIComponent('США'))).toBe(true)
  // An IPv6 host keeps its main port alone: Mihomo cuts hop ports only off a host without ']'.
  expect(linkOf({ ...server, server: '2001:db8::1' }).startsWith('hysteria2://pass%20word@[2001:db8::1]:443/?')).toBe(true)
  const { port: _port, ...portless } = server
  expect(linkOf({ ...portless, server: '2001:db8::1' }).startsWith('hysteria2://pass%20word@[2001:db8::1]:20000/?')).toBe(true)
  const { ports: _, obfs: __, ...single } = server
  const plain = linkOf(single)
  expect(plain.startsWith('hysteria2://pass%20word@us.example.net:443/?')).toBe(true)
  expect(paramsOf(plain)).not.toHaveProperty('obfs-password')
})

test('tuic, anytls and shadowsocks follow their usual links', () => {
  const tuic = linkOf({
    type: 'tuic',
    server: 'tuic.example.net',
    port: 443,
    uuid: 'u',
    password: 'p',
    'congestion-controller': 'bbr',
    'udp-relay-mode': 'native',
    'disable-sni': true,
    alpn: ['h3'],
    sni: 'tuic.example.net',
  })
  expect(tuic.startsWith('tuic://u:p@tuic.example.net:443?')).toBe(true)
  expect(paramsOf(tuic)).toEqual({
    congestion_control: 'bbr',
    alpn: 'h3',
    sni: 'tuic.example.net',
    disable_sni: '1',
    udp_relay_mode: 'native',
  })
  // TUIC v4: the token alone in the user part, as Mihomo reads it.
  expect(linkOf({ type: 'tuic', server: 't.example.net', port: 1, token: 'to ken' }, 'n')).toBe(
    'tuic://to%20ken@t.example.net:1#n',
  )

  const anytls = linkOf({
    type: 'anytls',
    server: 'a.example.net',
    port: 443,
    password: 'p',
    sni: 'a.example.net',
    fingerprint: 'ef'.repeat(32),
  })
  expect(anytls.startsWith('anytls://p@a.example.net:443/?')).toBe(true)
  expect(paramsOf(anytls)).toEqual({ sni: 'a.example.net', hpkp: 'ef'.repeat(32) })

  // SIP002: URL-safe base64 of method:password without padding.
  const ss: Server = { type: 'ss', server: '192.168.100.1', port: 8888, cipher: 'aes-128-gcm', password: 'test' }
  expect(linkOf(ss, 'Example1')).toBe('ss://YWVzLTEyOC1nY206dGVzdA@192.168.100.1:8888#Example1')
  expect(
    linkOf({ ...ss, plugin: 'obfs', 'plugin-opts': { mode: 'http', host: 'example.com' } }, 'x'),
  ).toBe(
    'ss://YWVzLTEyOC1nY206dGVzdA@192.168.100.1:8888/?plugin=obfs-local%3Bobfs%3Dhttp%3Bobfs-host%3Dexample.com#x',
  )
  // SIP003 escapes ; = and the backslash inside an option.
  expect(
    linkOf(
      { ...ss, plugin: 'v2ray-plugin', 'plugin-opts': { mode: 'websocket', path: '/a;b=c', tls: true } },
      'x',
    ),
  ).toContain('plugin=' + encodeURIComponent('v2ray-plugin;mode=websocket;path=/a\\;b\\=c;tls'))
  expect(shareLink({ ...ss, plugin: 'shadow-tls' }, 'x')).toEqual({ problem: 'ssPlugin' })
})

test('a type without a share link and a server missing its key say why', () => {
  expect(shareLink({ type: 'mieru', server: 'fi.example.net', 'port-range': '1-2' }, 'x')).toEqual({
    problem: 'type',
  })
  expect(shareLink({ type: 'vless', server: 'x', port: 443 }, 'x')).toEqual({ problem: 'missing' })
  expect(shareLink({ type: 'vless', server: 'x', uuid: 'u' }, 'x')).toEqual({ problem: 'missing' })
})
