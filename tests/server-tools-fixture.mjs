// The servers of a synthetic running subscription, with what the backend keeps about them:
// the person's edits, the subscription's TLS fingerprint, latency and deep checks. The browser
// suite and the stand put it over their own backends. Every name and address is fictional.

const clone = (value) => structuredClone(value)
const isMap = (value) =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** One server per kind the settings dialog shows, in the order of `names`. */
export function sampleServers(names) {
  const kinds = [
    (name) => ({
      name,
      type: 'vless',
      server: 'lv.example.net',
      port: 443,
      uuid: '00000000-0000-4000-8000-000000000001',
      network: 'tcp',
      tls: true,
      servername: 'www.example.com',
      flow: 'xtls-rprx-vision',
      'reality-opts': { 'public-key': 'cHVibGljLWtleS1leGFtcGxl', 'short-id': '6ba85179' },
    }),
    (name) => ({
      name,
      type: 'vless',
      server: 'de.example.net',
      port: 443,
      uuid: '00000000-0000-4000-8000-000000000002',
      network: 'ws',
      tls: true,
      servername: 'de.example.net',
      'client-fingerprint': 'chrome',
      alpn: ['h2', 'http/1.1'],
      'ws-opts': {
        path: '/ws',
        headers: { Host: 'cdn.example.net', 'User-Agent': 'Mozilla/5.0' },
        'max-early-data': 2048,
        'early-data-header-name': 'Sec-WebSocket-Protocol',
      },
    }),
    (name) => ({
      name,
      type: 'trojan',
      server: 'de2.example.net',
      port: 8443,
      password: 'example-password',
      sni: 'de2.example.net',
      network: 'grpc',
      'grpc-opts': { 'grpc-service-name': 'tunnel' },
    }),
    (name) => ({
      name,
      type: 'hysteria2',
      server: 'us.example.net',
      port: 443,
      password: 'example-password',
      sni: 'us.example.net',
    }),
    (name) => ({
      name,
      type: 'vmess',
      server: 'reserve.example.net',
      port: 80,
      uuid: '00000000-0000-4000-8000-000000000005',
      alterId: 0,
      cipher: 'auto',
      network: 'xhttp',
      'xhttp-opts': { path: '/x', host: 'reserve.example.net', mode: 'auto' },
    }),
    // A port range instead of a port, as mieru servers give it.
    (name) => ({
      name,
      type: 'mieru',
      server: 'fi.example.net',
      'port-range': '2090-2099',
      transport: 'TCP',
      username: 'example',
      password: 'example-password',
    }),
  ]
  return Object.fromEntries(
    names.map((name, index) => [name, kinds[index % kinds.length](name)]),
  )
}

function apply(base, fields = {}) {
  const server = { ...base }
  for (const [key, value] of Object.entries(fields)) {
    if (key === 'name') continue
    if (value === null) delete server[key]
    else server[key] = clone(value)
  }
  return server
}

/** What the core runs: the edit, then the subscription's fingerprint, then Abysse's own fixes. */
function running(base, edit, fingerprint) {
  const server = apply(base, edit?.fields)
  const kind = String(server.type).toLowerCase()
  const reality = isMap(server['reality-opts'])
  const shaped =
    ['trojan', 'anytls'].includes(kind) ||
    (['vless', 'vmess'].includes(kind) && (server.tls === true || reality))
  if (shaped && !(edit?.fields && 'client-fingerprint' in edit.fields)) {
    const chosen = { firefox: 'firefox', safari: 'safari', compatible: reality ? null : 'firefox120' }[fingerprint]
    if (chosen) server['client-fingerprint'] = chosen
    const value = server['client-fingerprint']
    if (reality && (!value || value === 'random' || value === 'none'))
      server['client-fingerprint'] = 'firefox'
  }
  if (reality && !('support-x25519mlkem768' in server['reality-opts']))
    server['reality-opts'] = { ...server['reality-opts'], 'support-x25519mlkem768': true }
  return server
}

const refuse = (detail) => {
  throw { code: 'SERVER_EDIT_INVALID', detail }
}

function validate(edit, base) {
  if ((edit.label ?? '').trim().length > 64)
    refuse('the name is longer than 64 characters')
  for (const [key, value] of Object.entries(edit.fields ?? {})) {
    if (key === 'name') refuse('the server name cannot change; set a label instead')
    if (key === 'port' && !(Number.isInteger(value) && value >= 1 && value <= 65535))
      refuse('port must be a number from 1 to 65535')
    if (key === 'server' && (typeof value !== 'string' || /\s/.test(value)))
      refuse('server must not contain spaces')
    if (key === 'network' && value !== null && !['tcp', 'ws', 'http', 'h2', 'grpc', 'xhttp'].includes(value))
      refuse(`unknown network ${value}`)
  }
  const reality =
    'reality-opts' in (edit.fields ?? {})
      ? isMap(edit.fields['reality-opts'])
      : isMap(base['reality-opts'])
  const fingerprint = edit.fields?.['client-fingerprint']
  if (reality && fingerprint !== undefined && !['chrome', 'firefox', 'safari'].includes(fingerprint))
    refuse('a Reality server connects only with chrome, firefox or safari')
}

const delayOf = (name) =>
  40 + ([...name].reduce((sum, char) => sum + char.charCodeAt(0), 0) % 160)

/**
 * `names`: the servers of the running subscription `profileUid`. `provided` are servers of a
 * proxy provider: the core fetches them, so they have no settings here.
 */
export function serverTools({ names, profileUid = 'A', provided = [], pingMs = 450, deepMs = 1400, cancelMs = 0 }) {
  const bases = sampleServers(names)
  const state = {
    edits: {},
    fingerprint: null,
    calls: [],
    /** Answers the next edit with this outcome instead of keeping it, as an invalid config would. */
    nextOutcome: null,
    /** While set, latency checks wait for it. */
    pingHold: null,
    pending: new Set(),
    /** While set, saving an edit waits for it, as the core checking a config does. */
    editHold: null,
  }
  const marks = () => {
    const result = {}
    for (const [name, edit] of Object.entries(state.edits)) {
      if (!bases[name]) continue
      result[name] = {
        label: edit.label ?? null,
        edited: Object.keys(edit.fields ?? {}).length > 0,
      }
    }
    return result
  }
  const outcome = () => {
    const next = state.nextOutcome
    state.nextOutcome = null
    return next
  }

  /** The commands it answers; anything else returns undefined for the backend under it. */
  async function invoke(command, args = {}) {
    switch (command) {
      case 'get_server_marks':
        return marks()
      case 'get_server_settings': {
        state.calls.push({ command, ...args })
        if (args.profileUid !== profileUid)
          throw { code: 'SERVER_NOT_RUNNING', detail: 'the subscription is not the running one' }
        const base = bases[args.name]
        if (!base || provided.includes(args.name))
          throw { code: 'SERVER_NOT_EDITABLE', detail: 'the server comes from a proxy provider or is gone' }
        const edit = state.edits[args.name] ?? null
        return {
          current: running(base, edit, state.fingerprint),
          base: clone(base),
          edit: clone(edit),
          fingerprint: state.fingerprint,
        }
      }
      case 'set_server_edit': {
        state.calls.push({ command, ...clone(args) })
        await state.editHold
        const edit = args.edit
        const label = edit?.label?.trim() || undefined
        const fields = edit?.fields ?? {}
        const kept = label || Object.keys(fields).length ? { ...(label ? { label } : {}), ...(Object.keys(fields).length ? { fields } : {}) } : null
        if (kept) {
          if (args.profileUid !== profileUid)
            throw { code: 'SERVER_NOT_RUNNING', detail: 'the subscription is not the running one' }
          validate(kept, bases[args.name])
        }
        const refused = outcome()
        if (refused) return refused
        if (kept) state.edits[args.name] = clone(kept)
        else delete state.edits[args.name]
        return { status: 'valid' }
      }
      case 'set_profile_fingerprint': {
        state.calls.push({ command, ...args })
        const refused = outcome()
        if (refused) return refused
        state.fingerprint = args.fingerprint
        return { status: 'valid' }
      }
      case 'reset_server_edits': {
        state.calls.push({ command, ...args })
        state.edits = {}
        return { status: 'valid' }
      }
      case 'abysse_ping': {
        state.calls.push({ command, name: args.proxyName })
        await state.pingHold
        await new Promise((resolve) => setTimeout(resolve, pingMs))
        return { status: 'passed', delay: delayOf(args.proxyName) }
      }
      case 'run_node_deep_check': {
        state.calls.push({ command, node: args.request.node })
        const cancelled = await new Promise((resolve) => {
          const timer = setTimeout(() => {
            state.pending.delete(stop)
            resolve(false)
          }, deepMs)
          const stop = () => {
            clearTimeout(timer)
            resolve(true)
          }
          state.pending.add(stop)
        })
        if (cancelled) {
          // The backend takes a moment to call the download off.
          await new Promise((resolve) => setTimeout(resolve, cancelMs))
          return { verdict: null, failure: 'cancelled', received: 0, expected: 1048576, millis: null }
        }
        return { verdict: 'passed', failure: null, received: 1048576, expected: 1048576, millis: 900 + delayOf(args.request.node) * 4 }
      }
      case 'cancel_region_check':
        state.calls.push({ command })
        for (const stop of state.pending) stop()
        state.pending.clear()
        return null
      default:
        return undefined
    }
  }

  /** The running profile as the subscription list gets it: its fingerprint and edits. */
  const profileItem = (item) =>
    item.uid === profileUid
      ? {
          ...item,
          ...(state.fingerprint ? { fingerprint: state.fingerprint } : {}),
          ...(Object.keys(state.edits).length ? { servers: clone(state.edits) } : {}),
        }
      : item

  return { state, bases, invoke, profileItem }
}
