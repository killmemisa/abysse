import assert from 'node:assert/strict'

import { syntheticBackend, targets } from './modules-ui-fixture.mjs'

const yaml =
  'mode: rule\nproxies: []\nproxy-groups: []\nrules:\n  - MATCH,DIRECT\n'
const script = 'function main(config) { return config }\n'
const sequence = 'prepend: []\nappend: []\ndelete: []\n'
const valid = { status: 'valid' }
const gib = 1024 ** 3

function remote(uid, now) {
  const host = uid.toLowerCase() + '.profiles.test'
  const option = Object.fromEntries(
    ['rules', 'groups', 'proxies', 'merge', 'script'].map((kind) => [
      kind,
      uid + '-' + kind,
    ]),
  )
  return {
    uid,
    name: 'Орбита ' + uid,
    type: 'remote',
    file: uid + '.yaml',
    url: 'https://' + host + '/feed?token=fictional-' + uid,
    home: 'https://' + host,
    provider:
      uid === 'A'
        ? {
            announce:
              'Сервер в Амстердаме на обслуживании до 06:00.\nОстальные работают.',
            support_url: 'https://' + host + '/support',
          }
        : undefined,
    desc: uid === 'A' ? 'Основная подписка' : 'Резервная подписка',
    updated: now - (uid === 'A' ? 23 : 58) * 60,
    option: {
      ...option,
      allow_auto_update: true,
      update_interval: 180,
      danger_accept_invalid_certs: false,
    },
    extra: {
      upload: (uid === 'A' ? 5 : 2) * gib,
      download: (uid === 'A' ? 33 : 11) * gib,
      total: (uid === 'A' ? 128 : 64) * gib,
      expire: now + (uid === 'A' ? 27 : 14) * 86400,
    },
  }
}

// Where PrfItem::from_url_with_route (src-tauri/src/config/prfitem.rs) sends
// the request under the route the settings chose.
export function updateRoute(directOnce, route) {
  if (directOnce || route === 'direct') return 'direct'
  if (route === 'vpn_only') return 'subscription'
  return 'subscription, then direct'
}

export function profileBackend() {
  const shell = syntheticBackend()
  const now = Math.floor(Date.now() / 1000)
  const profiles = { current: 'A', items: [remote('A', now), remote('B', now)] }
  const cleanModuleView = structuredClone(shell.views.B)
  const files = new Map([
    ['Merge', '{}\n'],
    ['Script', script],
  ])
  for (const row of profiles.items) {
    files.set(row.uid, yaml)
    for (const kind of ['merge', 'script', 'rules', 'groups', 'proxies']) {
      const data = { merge: '{}\n', script }[kind] ?? sequence
      files.set(row.option[kind], data)
    }
  }
  const de = targets[1]
  shell.views.A.settings.modules.find((row) => row.id === 'youtube').action = {
    kind: 'target',
    name: de.name,
    targetKind: de.kind,
    provider: de.provider,
  }
  const control = {
    pauseSwitch: null,
    switchOutcome: null,
    failImport: null,
    failUpdate: null,
    failPatch: null,
    pendingLink: null,
    // `abysse_subscription_route` as the backend reports it.
    route: 'vpn_only',
    // Under «VPN first» an update then comes back fetched past the VPN.
    vpnDead: false,
    clipboard: 'https://clipboard.test/feed',
  }
  const calls = []
  let imports = 0
  let localFiles = 0
  const item = (uid) => {
    const row = profiles.items.find((profile) => profile.uid === uid)
    assert.ok(row, 'unknown synthetic profile ' + uid)
    return row
  }
  function take(key) {
    const value = control[key]
    control[key] = null
    return value
  }
  function fail(key) {
    const failure = take(key)
    if (failure) throw failure
  }
  function addProfile(row, content) {
    profiles.items.push(row)
    files.set(row.uid, content)
    shell.views[row.uid] = {
      ...structuredClone(cleanModuleView),
      profileUid: row.uid,
    }
  }
  function addRemote(url, name, option) {
    const parsed = new URL(url)
    assert.match(parsed.hostname, /\.(test|invalid)$/)
    const uid = 'imported-' + ++imports
    const row = {
      uid,
      type: 'remote',
      name: name || parsed.hostname,
      file: uid + '.yaml',
      url,
      desc: '',
      updated: now,
      option,
    }
    addProfile(row, yaml)
  }
  async function invoke(command, args = {}) {
    calls.push({ command, ...structuredClone(args) })
    switch (command) {
      case 'get_profiles':
        return structuredClone(profiles)
      case 'get_verge_config':
        return {
          ...(await shell.invoke(command, args)),
          abysse_subscription_route: control.route,
          abysse_subscription_auto_update: true,
        }
      case 'get_pending_deep_link_import':
        return control.pendingLink
      case 'answer_deep_link_import': {
        const request = control.pendingLink
        assert.equal(request?.id, args.id)
        control.pendingLink = null
        if (args.accept) addRemote(request.url, request.name)
        return null
      }
      case 'get_routing_modules':
        assert.ok(shell.views[args.profileUid])
        shell.views[args.profileUid].active =
          profiles.current === args.profileUid
        return structuredClone(shell.views[args.profileUid])
      case 'patch_profiles_config': {
        const uid = args.profiles.current
        item(uid)
        const outcome = take('switchOutcome') ?? valid
        await take('pauseSwitch')
        if (outcome.status === 'valid') profiles.current = uid
        return outcome
      }
      case 'update_profile':
        assert.equal(item(args.index).type, 'remote')
        calls.at(-1).route = updateRoute(args.directOnce, control.route)
        fail('failUpdate')
        item(args.index).updated = Math.floor(Date.now() / 1000)
        if (
          control.route === 'vpn_first' &&
          control.vpnDead &&
          !args.directOnce
        )
          item(args.index).updated_direct = true
        else delete item(args.index).updated_direct
        return null
      case 'import_profile':
        fail('failImport')
        addRemote(args.url, null, args.option)
        return null
      case 'create_profile': {
        const { item: created, fileData } = args
        if (created.type === 'remote') {
          addRemote(created.url, created.name, created.option)
        } else {
          assert.equal(created.type, 'local')
          const uid = 'local-' + ++localFiles
          addProfile(
            {
              ...created,
              uid,
              file: uid + '.yaml',
              updated: now,
            },
            fileData,
          )
        }
        return null
      }
      case 'patch_profile': {
        const row = item(args.index)
        fail('failPatch')
        const { pinned, ...patch } = args.profile
        for (const [key, value] of Object.entries(patch)) {
          if (value != null) row[key] = value
        }
        // As place_by_pin in src-tauri/src/config/profiles.rs: a new pin goes
        // after the pinned ones, an unpinned item right after them.
        if (pinned != null && pinned !== !!row.pinned) {
          if (pinned) row.pinned = true
          else delete row.pinned
          const items = profiles.items
          items.splice(items.indexOf(row), 1)
          const at = pinned
            ? items.reduce(
                (last, other, index) => (other.pinned ? index : last),
                -1,
              ) + 1
            : items.findIndex((other) => !other.pinned)
          items.splice(at < 0 ? items.length : at, 0, row)
        }
        return null
      }
      case 'reorder_profile': {
        const moved = item(args.activeId)
        const target = item(args.overId)
        const from = profiles.items.indexOf(moved)
        const to = profiles.items.indexOf(target)
        profiles.items.splice(from, 1)
        profiles.items.splice(to, 0, moved)
        return null
      }
      case 'delete_profile': {
        const row = item(args.index)
        profiles.items.splice(profiles.items.indexOf(row), 1)
        if (profiles.current === row.uid)
          profiles.current = profiles.items[0]?.uid ?? null
        files.delete(row.uid)
        delete shell.views[row.uid]
        return null
      }
      case 'get_next_update_time':
        return item(args.uid).option?.allow_auto_update ? now + 5400 : null
      case 'view_profile':
      case 'read_profile_file':
        assert.ok(files.has(args.index), 'unknown synthetic file ' + args.index)
        return command === 'view_profile' ? null : files.get(args.index)
      case 'save_profile_file':
        assert.ok(files.has(args.index), 'unknown synthetic file ' + args.index)
        files.set(args.index, args.fileData)
        return valid
      case 'get_runtime_yaml':
        return yaml
      case 'get_runtime_logs':
        return {}
      case 'enhance_profiles':
        return valid
      case 'plugin:clipboard-manager|read_text':
        return control.clipboard
      case 'plugin:clipboard-manager|write_text':
        control.clipboard = args.text
        return null
      case 'plugin:opener|open_url':
        assert.match(new URL(args.url).hostname, /\.(test|invalid)$/)
        return null
      default:
        return shell.invoke(command, args)
    }
  }
  return { invoke, calls, profiles, views: shell.views, control, files }
}
