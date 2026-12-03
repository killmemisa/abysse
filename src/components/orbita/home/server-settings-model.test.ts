import { expect, test } from 'vitest'

import {
  applyFields,
  editFields,
  fieldsToSave,
  firstAt,
  fromYaml,
  isVision,
  labelLength,
  problems,
  realityKeyMissing,
  refusedField,
  securityChoices,
  securityOf,
  shownChecks,
  typedText,
  validPin,
  visionAllowed,
  withFirst,
  withExact,
  withNetwork,
  withNetworkOf,
  withSecurity,
  withSecurityOf,
  withSwitch,
  withValue,
  withXhttpExtra,
  withoutEmptyItems,
  xhttpExtraOf,
  yamlServer,
  type Server,
} from './server-settings-model'

const base: Server = {
  name: '🇩🇪 Germany | Frankfurt-1',
  type: 'vless',
  server: 'de.example.net',
  port: 443,
  uuid: '00000000-0000-0000-0000-000000000000',
  network: 'ws',
  tls: true,
  servername: 'de.example.net',
  'ws-opts': {
    path: '/old',
    headers: { Host: 'cdn.example.net', 'User-Agent': 'x' },
    'max-early-data': 2048,
  },
  'http-opts': { path: ['/a', '/b'], headers: { Host: ['h1', 'h2'] } },
}

test('only the keys that differ from the subscription are kept, whole', () => {
  let wanted = withValue(base, ['port'], 8443)
  wanted = withValue(wanted, ['ws-opts', 'path'], '/new')
  expect(editFields(base, wanted)).toEqual({
    port: 8443,
    'ws-opts': {
      path: '/new',
      headers: { Host: 'cdn.example.net', 'User-Agent': 'x' },
      'max-early-data': 2048,
    },
  })
})

test('a nested map keeps its other keys when one key inside changes', () => {
  const wanted = withValue(base, ['ws-opts', 'headers', 'Host'], 'edge.example.net')
  expect(editFields(base, wanted)['ws-opts']).toEqual({
    path: '/old',
    headers: { Host: 'edge.example.net', 'User-Agent': 'x' },
    'max-early-data': 2048,
  })
})

test('a cleared first item keeps its place, so the next one typed lands there', () => {
  const cleared = withFirst(base, ['http-opts', 'path'], '')
  expect(firstAt(cleared, ['http-opts', 'path'])).toBe('')
  expect(editFields(base, withFirst(cleared, ['http-opts', 'path'], '/c'))['http-opts']).toEqual({
    path: ['/c', '/b'],
    headers: { Host: ['h1', 'h2'] },
  })
  // The last item cleared takes the option away.
  const single = withFirst(base, ['ws-opts', 'paths'], '')
  expect(single['ws-opts']).toEqual(base['ws-opts'])
})

test('a list option changes its first item and keeps the rest', () => {
  const wanted = withFirst(base, ['http-opts', 'path'], '/c')
  expect(editFields(base, wanted)['http-opts']).toEqual({
    path: ['/c', '/b'],
    headers: { Host: ['h1', 'h2'] },
  })
})

test('a value put back as in the subscription leaves the edit', () => {
  const edited = applyFields(base, { port: 8443, servername: 'x.example' })
  const back = withValue(edited, ['port'], 443)
  expect(editFields(base, back)).toEqual({ servername: 'x.example' })
  expect(editFields(base, withValue(back, ['servername'], 'de.example.net'))).toEqual({})
})

test('a key taken away is null, and the name never reaches the edit', () => {
  const wanted = withValue({ ...base, name: 'renamed' }, ['servername'], '')
  expect(editFields(base, wanted)).toEqual({ servername: null })
})

test('the edit applies over the subscription, null removing a key', () => {
  expect(applyFields(base, { port: 1, tls: null, name: 'x' })).toMatchObject({
    name: base.name,
    port: 1,
  })
  expect(applyFields(base, { tls: null })).not.toHaveProperty('tls')
})

test('turning a switch off that the subscription never set leaves no edit', () => {
  const on = withSwitch(base, base, ['skip-cert-verify'], true)
  expect(editFields(base, on)).toEqual({ 'skip-cert-verify': true })
  expect(editFields(base, withSwitch(on, base, ['skip-cert-verify'], false))).toEqual({})
  const reality: Server = { ...base, 'reality-opts': { 'public-key': 'k' } }
  const mlkem = withSwitch(reality, reality, ['reality-opts', 'support-x25519mlkem768'], true)
  expect(editFields(reality, mlkem)).toEqual({
    'reality-opts': { 'public-key': 'k', 'support-x25519mlkem768': true },
  })
})

test('the form finds what the core would refuse, in what the person changed', () => {
  expect(problems(base, base, '', '443')).toEqual({})
  expect(problems(base, { ...base, server: 'a b' }, '', '0')).toEqual({
    server: 'serverSpaces',
    port: 'portRange',
  })
  expect(problems(base, { ...base, server: '' }, 'x'.repeat(65), '65536')).toEqual({
    label: 'labelLong',
    server: 'serverRequired',
    port: 'portRange',
  })
  expect(problems(base, { ...base, network: 'quic' }, '', '443').network).toBe(
    'networkUnknown',
  )
})

test("the subscription's own odd values never stop a save", () => {
  // A network the form does not know, SNI with TLS off, no port at all (a port range).
  const odd: Server = {
    name: 'mieru',
    type: 'mieru',
    server: 'm.example.net',
    'port-range': '2090-2099',
    network: 'quic',
    servername: 'a b',
  }
  expect(problems(odd, odd, 'Работа', '')).toEqual({})
  expect(problems(odd, odd, 'Работа', '2095')).toEqual({})
  expect(problems(odd, odd, '', '70000')).toEqual({ port: 'portRange' })
  // A port the subscription gives cannot simply be cleared.
  const { port: _, ...portless } = base
  expect(problems(base, portless, '', '')).toEqual({
    port: 'portRange',
  })
})

test('a label is counted in characters, as the backend counts it', () => {
  const emoji = '🚀'.repeat(64)
  expect(emoji.length).toBe(128)
  expect(labelLength(emoji)).toBe(64)
  expect(problems(base, base, emoji, '443')).toEqual({})
  expect(problems(base, base, emoji + 'x', '443')).toEqual({ label: 'labelLong' })
})

test('one-line fields go without spaces at their ends', () => {
  expect(typedText('  de.example.net ')).toBe('de.example.net')
  expect(typedText('   ')).toBeUndefined()
  expect(typedText(' ', true)).toBe('')
  const wanted = withValue(base, ['servername'], typedText(' cdn.example.net '))
  expect(editFields(base, wanted)).toEqual({ servername: 'cdn.example.net' })
})

test('a cleared Reality key stays a Reality server and is refused before saving', () => {
  const reality: Server = {
    ...base,
    'reality-opts': { 'public-key': 'k', 'short-id': 'ab' },
  }
  const cleared = withValue(reality, ['reality-opts', 'public-key'], typedText('', true), true)
  expect(cleared['reality-opts']).toEqual({ 'public-key': '', 'short-id': 'ab' })
  const keyOnly: Server = { ...base, 'reality-opts': { 'public-key': 'k' } }
  expect(
    withValue(keyOnly, ['reality-opts', 'public-key'], '', true)['reality-opts'],
  ).toEqual({ 'public-key': '' })
  expect(problems(reality, cleared, '', '443')).toEqual({ publicKey: 'publicKeyRequired' })
})

test('a picked fingerprint is kept even when it equals the subscription\'s', () => {
  const tls: Server = { ...base, 'client-fingerprint': 'chrome' }
  // Picked chrome against a subscription-wide Safari: the edit must hold chrome.
  expect(fieldsToSave(tls, tls, true)).toEqual({ 'client-fingerprint': 'chrome' })
  // By default the key never goes, whatever the form holds.
  expect(fieldsToSave(tls, { ...tls, 'client-fingerprint': 'firefox' }, false)).toEqual({})
  expect(fieldsToSave(tls, { ...tls, port: 8443 }, false)).toEqual({ port: 8443 })
  // A pick with no value at all (a YAML line written as null) is sent as such.
  const { 'client-fingerprint': _, ...without } = tls
  expect(fieldsToSave(tls, without, true)).toEqual({ 'client-fingerprint': null })
})

test('a refusal of the backend points at its field', () => {
  expect(refusedField('port must be a number from 1 to 65535')).toBe('port')
  expect(refusedField('server must not contain spaces')).toBe('server')
  expect(refusedField('servername must not contain spaces')).toBe('sni')
  expect(refusedField('a Reality server connects only with chrome, firefox or safari')).toBe('fingerprint')
  expect(refusedField('the server name cannot change; set a label instead')).toBe('yaml')
  expect(refusedField('something else')).toBeNull()
})

test('in YAML the fingerprint line decides: a line is a pick, no line is the default', () => {
  const plain: Server = { ...base }
  // A pick of the subscription's own value shows as a line and stays a pick.
  const picked = { ...plain, 'client-fingerprint': 'chrome' }
  expect(yamlServer(picked, true)).toHaveProperty('client-fingerprint', 'chrome')
  // By default the line is not shown, whatever the form holds.
  expect(yamlServer({ ...plain, 'client-fingerprint': 'chrome' }, false)).not.toHaveProperty(
    'client-fingerprint',
  )
  const kept = fromYaml(picked, plain)
  expect(kept.explicitFingerprint).toBe(true)
  expect(fieldsToSave(plain, kept.wanted, kept.explicitFingerprint)).toEqual({
    'client-fingerprint': 'chrome',
  })
  // The line removed: back to the default, never a removal the backend would refuse.
  const removed = fromYaml(plain, { ...plain, 'client-fingerprint': 'safari' })
  expect(removed.explicitFingerprint).toBe(false)
  expect(
    fieldsToSave({ ...plain, 'client-fingerprint': 'safari' }, removed.wanted, removed.explicitFingerprint),
  ).toEqual({})
  const noneAtAll = fromYaml(plain, plain)
  expect(fieldsToSave(plain, noneAtAll.wanted, noneAtAll.explicitFingerprint)).toEqual({})
})

test('empty list items go on saving, and a list left empty takes its key with it', () => {
  const cleared = withFirst(base, ['http-opts', 'path'], '')
  expect(withoutEmptyItems(cleared)['http-opts']).toEqual({
    path: ['/b'],
    headers: { Host: ['h1', 'h2'] },
  })
  const single: Server = { ...base, 'http-opts': { path: ['/a'] } }
  const emptied = withoutEmptyItems(withFirst(single, ['http-opts', 'path'], ''))
  expect(emptied).not.toHaveProperty('http-opts')
  expect(editFields(single, emptied)).toEqual({ 'http-opts': null })
  // What the subscription itself leaves empty stays as it is.
  const own: Server = { ...base, alpn: [], 'grpc-opts': {} }
  expect(editFields(own, withoutEmptyItems(own))).toEqual({})
})

test('encryption picks TLS and Reality as the core reads them', () => {
  const reality: Server = {
    ...base,
    'reality-opts': { 'public-key': 'key', 'short-id': 'ab' },
  }
  expect(securityOf(base)).toBe('tls')
  expect(securityOf(reality)).toBe('reality')
  expect(securityOf({ ...base, tls: false })).toBe('none')
  expect(securityChoices(base)).toEqual(['none', 'tls', 'reality'])
  expect(securityChoices({ type: 'trojan' })).toEqual(['tls', 'reality'])
  for (const type of ['hysteria2', 'tuic', 'anytls'])
    expect(securityChoices({ type })).toEqual(['tls'])
  expect(securityChoices({ type: 'ss' })).toEqual([])

  // None: TLS off, no Reality; the rest of the server stays.
  const none = withSecurity(reality, reality, 'none')
  expect(none.tls).toBe(false)
  expect(none).not.toHaveProperty('reality-opts')
  expect(none.uuid).toBe(base.uuid)
  expect(editFields(reality, none)).toEqual({ tls: false, 'reality-opts': null })
  // TLS: on, without Reality.
  const tls = withSecurity(reality, reality, 'tls')
  expect(tls.tls).toBe(true)
  expect(tls).not.toHaveProperty('reality-opts')
  // Back to Reality: the subscription's options return.
  expect(withSecurity(tls, reality, 'reality')['reality-opts']).toEqual(
    reality['reality-opts'],
  )
  // Reality on a TLS server: an empty key the form refuses until it is filled.
  const fresh = withSecurity(base, base, 'reality')
  expect(fresh.tls).toBe(true)
  expect(fresh['reality-opts']).toEqual({ 'public-key': '' })
  expect(problems(base, fresh, '', '443').publicKey).toBe('publicKeyRequired')
  // A bare server the subscription never gave TLS leaves no edit when it stays bare.
  const { tls: _, ...bare } = base
  expect(editFields(bare, withSecurity(bare, bare, 'none'))).toEqual({})
  // Trojan has no TLS switch: only Reality comes and goes.
  const trojan: Server = { type: 'trojan', server: 'x', port: 443, password: 'p' }
  expect(withSecurity(trojan, trojan, 'reality')).toEqual({
    ...trojan,
    'reality-opts': { 'public-key': '' },
  })
})

test('Firefox 120 is refused with Reality, as the core would', () => {
  const reality: Server = { ...base, 'reality-opts': { 'public-key': 'key' } }
  const picked = withValue(reality, ['client-fingerprint'], 'firefox120')
  expect(problems(reality, picked, '', '443').fingerprint).toBe(
    'fingerprintReality',
  )
  const compatible = withValue(base, ['client-fingerprint'], 'firefox120')
  const switched = withSecurity(compatible, compatible, 'reality')
  expect(problems(compatible, switched, '', '443').fingerprint).toBe(
    'fingerprintReality',
  )
  expect(problems(base, compatible, '', '443')).toEqual({})
})

test('ECH turns on and off inside its options and takes its ConfigList away', () => {
  const on = withSwitch(base, base, ['ech-opts', 'enable'], true)
  expect(on['ech-opts']).toEqual({ enable: true })
  const config = withValue(on, ['ech-opts', 'config'], 'AEX+DQBB')
  expect(editFields(base, config)).toEqual({
    'ech-opts': { enable: true, config: 'AEX+DQBB' },
  })
  // Off where the subscription had none: no edit at all.
  const off = withValue(
    withSwitch(config, base, ['ech-opts', 'enable'], false),
    ['ech-opts', 'config'],
    undefined,
  )
  expect(editFields(base, off)).toEqual({})
  // A subscription's own ECH turned off stays an explicit false, its other keys kept.
  const own: Server = {
    ...base,
    'ech-opts': { enable: true, 'query-server-name': 'q.example.net' },
  }
  expect(withSwitch(own, own, ['ech-opts', 'enable'], false)['ech-opts']).toEqual({
    enable: false,
    'query-server-name': 'q.example.net',
  })
})

test('a pinned certificate is 64 hex digits, alone or in pairs with colons', () => {
  const hex = 'a'.repeat(32) + 'B'.repeat(32)
  const pairs = hex.match(/../g) ?? []
  const quads = hex.match(/.{4}/g) ?? []
  expect(validPin(hex)).toBe(true)
  expect(validPin(pairs.join(':'))).toBe(true)
  expect(validPin(hex.slice(1))).toBe(false)
  expect(validPin('g'.repeat(64))).toBe(false)
  expect(validPin(quads.join(':'))).toBe(false)
  expect(problems(base, withValue(base, ['fingerprint'], 'abc'), '', '443').certPin).toBe(
    'certPin',
  )
  expect(problems(base, withValue(base, ['fingerprint'], hex), '', '443')).toEqual({})
  // The subscription's own odd value is left alone.
  const odd: Server = { ...base, fingerprint: 'abc' }
  expect(problems(odd, odd, '', '443')).toEqual({})
})

test('a cleared UUID or password is refused before saving', () => {
  expect(problems(base, withValue(base, ['uuid'], undefined), '', '443').uuid).toBe(
    'uuidRequired',
  )
  const trojan: Server = { type: 'trojan', server: 'x', port: 443, password: 'p' }
  expect(
    problems(trojan, withValue(trojan, ['password'], undefined), '', '443').password,
  ).toBe('passwordRequired')
})

test('the extra xhttp options merge with the subscription like any nested map', () => {
  const xhttp: Server = {
    ...base,
    network: 'xhttp',
    'xhttp-opts': {
      path: '/x',
      host: 'h.example.net',
      mode: 'auto',
      headers: { 'User-Agent': 'ua' },
      'x-padding-bytes': '100-1000',
    },
  }
  expect(xhttpExtraOf(xhttp)).toEqual({
    headers: { 'User-Agent': 'ua' },
    'x-padding-bytes': '100-1000',
  })
  // New extra keys replace the old ones; path, host and mode stay.
  const next = withXhttpExtra(xhttp, { 'no-grpc-header': true })
  expect(next['xhttp-opts']).toEqual({
    path: '/x',
    host: 'h.example.net',
    mode: 'auto',
    'no-grpc-header': true,
  })
  // The edit keeps the whole options map, as for ws-opts.
  expect(editFields(xhttp, next)).toEqual({ 'xhttp-opts': next['xhttp-opts'] })
  // Put back as in the subscription: no edit.
  expect(editFields(xhttp, withXhttpExtra(next, xhttpExtraOf(xhttp)))).toEqual({})
  // A path changed in its own row survives a change of the extra keys.
  const moved = withXhttpExtra(withValue(xhttp, ['xhttp-opts', 'path'], '/y'), {})
  expect(moved['xhttp-opts']).toEqual({
    path: '/y',
    host: 'h.example.net',
    mode: 'auto',
  })
  // Nothing left: the map goes.
  expect(
    withXhttpExtra({ ...base, 'xhttp-opts': { headers: { a: 'b' } } }, {}),
  ).not.toHaveProperty('xhttp-opts')
})

test('a revert puts back the subscription\'s empty values as they were', () => {
  const own: Server = {
    ...base,
    servername: '',
    'reality-opts': { 'public-key': 'key', 'short-id': '' },
  }
  const typed = withValue(own, ['reality-opts', 'short-id'], 'ab')
  const back = withExact(typed, ['reality-opts', 'short-id'], '')
  expect(back['reality-opts']).toEqual({ 'public-key': 'key', 'short-id': '' })
  expect(editFields(own, back)).toEqual({})
  expect(editFields(own, withExact(withValue(own, ['servername'], 'x'), ['servername'], ''))).toEqual({})
  // A key the subscription never had goes, and its emptied map with it.
  expect(withExact(withValue(base, ['ech-opts', 'enable'], true), ['ech-opts', 'enable'], undefined)).not.toHaveProperty('ech-opts')
})

test('encryption and network put what their hidden rows held back to the subscription\'s', () => {
  const typed = withValue(
    withValue(withValue(base, ['fingerprint'], 'abc'), ['name-cert-verify'], 'n.example.net'),
    ['ech-opts', 'enable'],
    true,
  )
  const reality = withSecurity(typed, base, 'reality')
  expect(reality).not.toHaveProperty('fingerprint')
  expect(reality).not.toHaveProperty('name-cert-verify')
  expect(reality).not.toHaveProperty('ech-opts')
  expect(problems(base, reality, '', '443').certPin).toBeUndefined()
  const none = withSecurity(
    withValue(withValue(base, ['servername'], 'with space'), ['client-fingerprint'], 'safari'),
    base,
    'none',
  )
  expect(none.servername).toBe(base.servername)
  expect(none).not.toHaveProperty('client-fingerprint')
  expect(editFields(base, none)).toEqual({ tls: false })

  const changedWs = withValue(base, ['ws-opts', 'path'], '/new')
  const grpc = withNetwork(changedWs, base, 'grpc')
  expect(grpc.network).toBe('grpc')
  expect(grpc['ws-opts']).toEqual(base['ws-opts'])
  expect(editFields(base, grpc)).toEqual({ network: 'grpc' })
  const xhttp: Server = { ...base, network: 'xhttp', 'xhttp-opts': { path: '/x' } }
  const back = withNetwork(withValue(xhttp, ['xhttp-opts', 'headers'], { a: 'b' }), xhttp, 'ws')
  expect(back['xhttp-opts']).toEqual({ path: '/x' })
  // tcp where the subscription names no network leaves no key.
  const { network: _, ...bare } = base
  expect(withNetwork(bare, bare, 'tcp')).not.toHaveProperty('network')
})

test('a way back goes as a choice does: what the hidden rows held goes back, no silent block', () => {
  const reality: Server = {
    ...base,
    'reality-opts': { 'public-key': 'key', 'short-id': 'ab' },
  }
  // Reality → TLS, a bad pin typed, then back to the subscription's encryption.
  const typed = withValue(withSecurity(reality, reality, 'tls'), ['fingerprint'], 'abc')
  expect(problems(reality, typed, '', '443').certPin).toBe('certPin')
  const back = withSecurityOf(typed, reality)
  expect(editFields(reality, back)).toEqual({})
  expect(problems(reality, back, '', '443')).toEqual({})
  // A bare server: TLS, a bad SNI, back to none.
  const { tls: _, ...bare } = base
  const sni = withValue(withSecurity(bare, bare, 'tls'), ['servername'], 'a b')
  expect(problems(bare, sni, '', '443').sni).toBe('sniSpaces')
  const none = withSecurityOf(sni, bare)
  expect(editFields(bare, none)).toEqual({})
  expect(problems(bare, none, '', '443')).toEqual({})
  // The network's way back takes the other network's options with it.
  const grpc = withValue(withNetwork(base, base, 'grpc'), ['grpc-opts', 'grpc-service-name'], 'g')
  expect(editFields(base, withNetworkOf(grpc, base))).toEqual({})
})

test('a problem on a hidden row never stops a save', () => {
  // A pin the form no longer shows (Reality hides it), an SNI under no encryption.
  const reality: Server = { ...base, 'reality-opts': { 'public-key': 'key' } }
  expect(problems(reality, withValue(reality, ['fingerprint'], 'abc'), '', '443')).toEqual({})
  const bare: Server = { ...base, tls: false }
  expect(problems(bare, withValue(bare, ['servername'], 'a b'), '', '443')).toEqual({})
  expect(shownChecks(reality).has('certPin')).toBe(false)
  expect(shownChecks(base).has('certPin')).toBe(true)
  expect(shownChecks(bare).has('sni')).toBe(false)
})

test('Vision goes with no encryption, unless VLESS encrypts by itself', () => {
  const vision: Server = { ...base, flow: 'xtls-rprx-vision' }
  expect(visionAllowed(vision)).toBe(true)
  const none = withSecurity(vision, vision, 'none')
  expect(none).not.toHaveProperty('flow')
  expect(visionAllowed(none)).toBe(false)
  expect(editFields(vision, none)).toEqual({ tls: false, flow: null })
  // Leaving none, by a choice or the way back, brings back the flow none took away.
  expect(withSecurity(none, vision, 'tls', 'xtls-rprx-vision').flow).toBe('xtls-rprx-vision')
  expect(editFields(vision, withSecurityOf(none, vision, 'xtls-rprx-vision'))).toEqual({})
  const encrypted: Server = { ...vision, encryption: 'mlkem768x25519plus.native.0rtt.key' }
  expect(withSecurity(encrypted, encrypted, 'none').flow).toBe('xtls-rprx-vision')
  expect(visionAllowed({ ...encrypted, tls: false })).toBe(true)
  expect(visionAllowed({ ...vision, tls: false, encryption: 'none' })).toBe(false)
})

test('a Reality edit without its key is found before it leaves, from the form or from YAML', () => {
  expect(realityKeyMissing({ 'reality-opts': { 'public-key': '' } })).toBe(true)
  expect(realityKeyMissing({ 'reality-opts': { 'short-id': 'ab' } })).toBe(true)
  expect(realityKeyMissing({ 'reality-opts': { 'public-key': ' k ' } })).toBe(false)
  expect(realityKeyMissing({ 'reality-opts': null })).toBe(false)
  expect(realityKeyMissing({})).toBe(false)
  // YAML that adds Reality without a key
  const parsed = { ...base, 'reality-opts': { 'short-id': 'ab' } }
  const back = fromYaml(parsed, base)
  expect(realityKeyMissing(fieldsToSave(base, back.wanted, back.explicitFingerprint))).toBe(true)
  // the backend's refusal names the key, before the fingerprint's words about Reality servers
  expect(refusedField('a Reality server needs its public key')).toBe('publicKey')
  expect(refusedField('a Reality server connects only with chrome, firefox or safari')).toBe(
    'fingerprint',
  )
})

test('a Flow «none» the person chose stays when encryption comes back', () => {
  const vision: Server = { ...base, flow: 'xtls-rprx-vision' }
  // Flow «none» under TLS, then encryption none, then TLS again: nothing to bring back.
  const chosen = withValue(vision, ['flow'], undefined)
  const none = withSecurity(chosen, vision, 'none')
  expect(withSecurity(none, vision, 'tls')).not.toHaveProperty('flow')
  expect(withSecurityOf(none, vision)).not.toHaveProperty('flow')
  // Every xtls-rprx-vision… is Vision to Mihomo, and goes under none the same way.
  expect(isVision('xtls-rprx-vision-udp443')).toBe(true)
  expect(isVision('')).toBe(false)
  const udp: Server = { ...base, flow: 'xtls-rprx-vision-udp443' }
  expect(withSecurity(udp, udp, 'none')).not.toHaveProperty('flow')
})

test('the way back to a subscription without TLS keeps its own flow, even a Vision it cannot run', () => {
  const { tls: _, ...bare } = base
  const broken: Server = { ...bare, flow: 'xtls-rprx-vision' }
  expect(visionAllowed(broken)).toBe(false)
  const tls = withSecurity(broken, broken, 'tls')
  expect(tls.flow).toBe('xtls-rprx-vision')
  // back to none: exactly the subscription, no unmarked flow: null
  expect(editFields(broken, withSecurityOf(tls, broken))).toEqual({})
})
