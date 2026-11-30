import assert from 'node:assert/strict'
import process from 'node:process'
import { test } from 'node:test'

import { syntheticBackend } from './modules-ui-fixture.mjs'
import { openSyntheticWebview } from './production-webview.mjs'

const capabilities = {
  udp: true,
  xudp: false,
  tfo: false,
  mptcp: false,
  smux: false,
}
const nodeNames = [
  '🇱🇻 Latvia | Riga-1',
  '🇩🇪 Germany | Frankfurt-1',
  '🇩🇪 Germany | Berlin-2',
  '🇺🇸 United States',
  'Reserve',
]

function proxyView(now) {
  const records = {}
  const members = nodeNames.map((name, index) => {
    const recordId = `node-${index}`
    records[recordId] = {
      recordId,
      name,
      type: 'Vless',
      history: [],
      source: { kind: 'core', proxyName: name },
      ...capabilities,
    }
    return { kind: 'node', name, recordId }
  })
  const group = (name) => ({
    name,
    type: 'Selector',
    now,
    hidden: false,
    history: [],
    members,
    ...capabilities,
  })
  return {
    schemaVersion: 1,
    global: group('GLOBAL'),
    direct: null,
    groups: [group('Abysse')],
    records,
    standalone: [],
    providers: [],
  }
}

async function homeBackend({
  subscription = true,
  tun = false,
  // The core runs whether or not anything is connected, as in the application.
  core = false,
  mainSwitch,
} = {}) {
  const shell = syntheticBackend()
  const profiles = await shell.invoke('get_profiles')
  profiles.items[0].extra = {
    upload: 12 * 2 ** 30,
    download: 30 * 2 ** 30,
    total: 100 * 2 ** 30,
    expire: 1900000000,
  }
  const state = {
    verge: {
      ...(await shell.invoke('get_verge_config')),
      enable_tun_mode: tun,
      enable_system_proxy: false,
      abysse_main_switch: mainSwitch,
    },
    running: tun || core,
    now: nodeNames[0],
    calls: [],
    lookups: { local: [], exit: [] },
    // What the core answers about the selected server; `hold` delays the answer.
    server: { status: 'reachable', delay: 87 },
    hold: null,
    checks: [],
    // The core reports that the computer has no network.
    lost: false,
  }
  const place = (fields) => ({
    info: { ...fields, source: 'ipwho.is' },
    failure: null,
    measuredAt: '2026-11-14T03:00:00+03:00',
  })
  const invoke = async (command, args) => {
    switch (command) {
      case 'get_profiles':
        return subscription ? profiles : { current: null, items: [] }
      case 'check_server':
        state.checks.push(args.proxyName)
        await state.hold
        return { ...state.server }
      case 'network_lost':
        return state.lost
      case 'get_local_network_info':
        state.lookups.local.push(args.how)
        return place({
          ip: '198.51.100.10',
          isp: 'Example Telecom',
          organization: 'Example Telecom',
          asn: 64500,
          city: 'Москва',
          region: 'Москва',
          country: 'RU',
          latitude: 55.76,
          longitude: 37.62,
          timezone: 'Europe/Moscow',
        })
      case 'get_exit_network_info':
        state.lookups.exit.push(args.request.node)
        return place({
          ip: '203.0.113.24',
          isp: 'Hetzner Online GmbH',
          organization: 'Hetzner',
          asn: 24940,
          city: 'Хельсинки',
          region: 'Уусимаа',
          country: 'FI',
          latitude: 60.17,
          longitude: 24.94,
          timezone: 'Europe/Helsinki',
        })
      case 'get_verge_config':
        return { ...state.verge }
      case 'patch_verge_config':
        state.calls.push({ command, payload: args.payload })
        Object.assign(state.verge, args.payload)
        await state.run(core || !!state.verge.enable_tun_mode)
        return null
      case 'restart_core':
        state.calls.push({ command })
        await state.run(true)
        return null
      case 'get_sys_proxy':
        // The page expects the port it displays: the default, since the stand names none.
        return {
          enable: !!state.verge.enable_system_proxy,
          server: '127.0.0.1:17897',
          bypass: '',
        }
      case 'get_runtime_state':
        return {
          ...(await shell.invoke(command, args)),
          mode: state.running ? 'Service' : 'NotRunning',
        }
      case 'plugin:mihomo|get_base_config':
        return {
          mode: 'rule',
          'mixed-port': 7897,
          tun: { enable: state.running && !!state.verge.enable_tun_mode },
        }
      case 'get_proxy_view':
        return proxyView(state.now)
      // Remnawave's «Server description» of two hosts, as an extended client gets them.
      case 'get_server_descriptions':
        return {
          [nodeNames[1]]: 'Для YouTube и игр',
          Reserve: 'Запасной на случай сбоев',
        }
      case 'plugin:mihomo|select_node_for_group': {
        const node = Object.values(args).find((value) =>
          nodeNames.includes(value),
        )
        state.calls.push({ command, node })
        state.now = node
        return null
      }
      case 'plugin:mihomo|ws_connections':
        state.stream = { channel: args.onMessage.id, index: 0 }
        return 1
      case 'get_kill_switch_state':
        return {
          sequence: 1,
          selected: false,
          tunRequested: !!state.verge.enable_tun_mode,
          canEnable: true,
          tun: 'ready',
          service: 'compatible',
          core: state.running ? 'serviceRunning' : 'stopped',
          lastOperation: 'unknown',
          needsRecovery: false,
        }
      default:
        return shell.invoke(command, args)
    }
  }
  return { state, invoke }
}

test('Home shows the observed connection over the live globe', {
  timeout: 180000,
}, async (t) => {
  const backend = await homeBackend()
  const { state } = backend
  const { page, origin, pageErrors } = await openSyntheticWebview(
    t,
    backend,
    process.env.ORBITA_DIST,
  )
  const shots = process.env.ORBITA_SHOTS
  const shot = async (name, settle = 1200) => {
    if (!shots) return
    await page.waitForTimeout(settle)
    await page.screenshot({ path: `${shots}/${name}.png` })
  }
  const calls = (command) =>
    state.calls.filter((call) => call.command === command)
  const emit = (event, payload) =>
    page.evaluate(
      (message) =>
        window.__TAURI_INTERNALS__.invoke('plugin:event|emit', message),
      { event, payload },
    )
  // The backend announces every change of the core's run state.
  state.run = async (running) => {
    state.running = running
    await emit(
      'verge://run-state-changed',
      await backend.invoke('get_runtime_state'),
    )
  }
  await page.goto(origin + '/')

  const orb = page.locator('.page-home .orb')
  const status = page.locator('#status')
  const card = page.locator('.server-card')
  const picker = page.getByRole('dialog')
  const rows = picker.getByRole('option')

  // Nothing is requested and no core runs: the screen claims no connection.
  await card.getByText('Латвия · Riga-1').waitFor()
  assert.equal(await orb.getAttribute('aria-pressed'), 'false')
  assert.equal(await status.locator('.status-timer').count(), 0)
  assert.equal(await page.locator('.quota').count(), 1)
  // Software WebGL needs several seconds to bake the planet.
  await shot('cp2-home-off', 9000)

  await card.click()
  await rows.first().waitFor()
  assert.equal(await rows.count(), nodeNames.length)
  // The subscription's description is the second line of its server, and the search finds it.
  assert.equal(
    await rows
      .filter({ hasText: 'Frankfurt-1' })
      .locator('.srow-desc')
      .innerText(),
    'Для YouTube и игр',
  )
  assert.equal(await picker.locator('.srow-desc').count(), 2)
  await shot('cp2-home-picker', 1600)
  await picker.locator('input').fill('berlin')
  await page.waitForFunction(
    () => document.querySelectorAll('.picker .srow').length === 1,
  )
  await picker.locator('input').fill('игр')
  await page.waitForFunction(
    () => document.querySelectorAll('.picker .srow').length === 1,
  )
  await rows.filter({ hasText: 'Frankfurt-1' }).waitFor()
  await picker.locator('input').fill('')
  await page.waitForFunction(
    (count) => document.querySelectorAll('.picker .srow').length === count,
    nodeNames.length,
  )

  // Choosing a server while disconnected selects it and asks for the connection. The tunnel
  // comes up, but the screen is "connecting" until the server answers through the core.
  let release
  state.hold = new Promise((resolve) => {
    release = resolve
  })
  await rows.filter({ hasText: 'Frankfurt-1' }).click()
  await page.locator('.orb[data-state="connecting"]').waitFor()
  while (!state.checks.length) await page.waitForTimeout(50)
  assert.equal(await orb.getAttribute('aria-pressed'), 'false')
  assert.equal(await page.locator('#orb-label').textContent(), 'Отключиться')
  assert.equal(await status.locator('.status-timer').count(), 0)
  await shot('home-checking', 1800)
  release()
  state.hold = null
  await page.waitForFunction(
    () =>
      document
        .querySelector('.page-home .orb')
        ?.getAttribute('aria-pressed') === 'true',
  )
  assert.deepEqual(state.checks, [nodeNames[1]])
  assert.deepEqual(calls('plugin:mihomo|select_node_for_group'), [
    { command: 'plugin:mihomo|select_node_for_group', node: nodeNames[1] },
  ])
  assert.deepEqual(calls('patch_verge_config'), [
    {
      command: 'patch_verge_config',
      payload: { enable_tun_mode: true, enable_system_proxy: false },
    },
  ])
  await picker.waitFor({ state: 'hidden' })
  await card.getByText('Германия · Frankfurt-1').waitFor()
  assert.equal(
    await card.locator('#server-label').innerText(),
    'Сервер · Для YouTube и игр',
  )
  await status.locator('.status-timer').waitFor()
  // Exit countries come from the nodes that carry traffic now; an unnamed node has none.
  const via = (id, node) => ({
    id,
    metadata: {
      network: 'tcp',
      type: 'Tun',
      host: 'site-' + id + '.example',
      sourceIP: '198.18.0.1',
      sourcePort: '50000',
      destinationPort: '443',
    },
    upload: 0,
    download: 0,
    start: new Date().toISOString(),
    chains: [node, 'Abysse'],
    rule: 'Match',
    rulePayload: '',
  })
  await page.waitForFunction(
    () => window.syntheticResponses['plugin:mihomo|ws_connections'],
  )
  await page.evaluate(
    ({ id, message }) =>
      window.__TAURI_INTERNALS__.runCallback(id, { message, index: 0 }),
    {
      id: state.stream.channel,
      message: {
        downloadTotal: 0,
        uploadTotal: 0,
        connections: [
          via('1', nodeNames[1]),
          via('2', nodeNames[0]),
          via('3', 'Reserve'),
          via('4', 'DIRECT'),
        ],
      },
    },
  )
  const routeNote = page.locator('.route-note')
  await routeNote.waitFor()
  assert.match(await routeNote.textContent(), /: 1$/)
  await shot('cp2-home-on', 2600)

  // The user's label opens a card about the user's own address; the address stays hidden
  // until asked for. The kept address is read first; with a subscription in place it is
  // asked once, unless it was kept. Nothing asks it again.
  assert.deepEqual(
    state.lookups.local.filter((how) => how !== 'saved'),
    ['once'],
  )
  await page.locator('.glabel-origin').focus()
  const youCard = page.locator('#globe-info-origin')
  await youCard.getByText('Example Telecom').first().waitFor()
  assert.match(
    await youCard.innerText(),
    /AS64500[\s\S]*Москва, Россия[\s\S]*Europe\/Moscow\s*UTC\+03:00 · \d\d:\d\d[\s\S]*•••[\s\S]*мимо VPN · ipwho\.is · 14\.11\.2026/,
  )
  assert.doesNotMatch(await youCard.innerText(), /198\.51\.100\.10/)
  await youCard
    .getByRole('button', { name: 'Показать IP-адрес' })
    .dispatchEvent('click')
  await youCard.getByText('198.51.100.10').waitFor()
  await shot('home-network-you', 800)
  await page.keyboard.press('Escape')
  await youCard.waitFor({ state: 'detached' })
  // The server's label tells where its exit address really is, asked through that server.
  await page.locator('.glabel-server').focus()
  const exitCard = page.locator('#globe-info-server')
  await exitCard.getByText('Hetzner Online GmbH').waitFor()
  assert.match(
    await exitCard.innerText(),
    /Хельсинки, Уусимаа, Финляндия[\s\S]*Europe\/Helsinki[\s\S]*другая страна: Германия/,
  )
  assert.deepEqual(state.lookups.exit, [nodeNames[1]])
  await shot('home-network-server', 800)
  await page.keyboard.press('Escape')

  // A server that does not carry traffic is never "connected"; each failure says what the
  // core saw, and the button still ends the connection.
  const failing = async (row, server, title, name) => {
    state.server = server
    await card.click()
    await rows.first().waitFor()
    await rows.filter({ hasText: row }).click()
    await picker.waitFor({ state: 'hidden' })
    await page
      .locator('#status.is-interrupted #status-text', { hasText: title })
      .waitFor()
    assert.equal(await orb.getAttribute('aria-pressed'), 'false')
    assert.equal(await page.locator('#orb-label').textContent(), 'Отключиться')
    assert.equal(await status.locator('.status-timer').count(), 0)
    await page.locator('#status-note').waitFor()
    await shot(name, 1600)
  }
  await failing(
    'Berlin-2',
    { status: 'failed', rejected: true },
    'Сервер отклонил подключение',
    'home-server-rejected',
  )
  await failing(
    'Riga-1',
    { status: 'timeout' },
    'Сервер не отвечает',
    'home-server-timeout',
  )
  await failing(
    'Reserve',
    { status: 'failed', rejected: false },
    'Не удаётся подключиться к серверу',
    'home-server-failed',
  )
  // A working server again: connected, with a fresh session.
  state.server = { status: 'reachable', delay: 87 }
  await card.click()
  await rows.first().waitFor()
  await rows.filter({ hasText: 'Frankfurt-1' }).click()
  await picker.waitFor({ state: 'hidden' })
  await page.locator('#status:not(.is-interrupted) .status-timer').waitFor()
  assert.equal(await orb.getAttribute('aria-pressed'), 'true')
  assert.equal(await page.locator('#status-note').count(), 0)

  // A lost network is noticed between two checks of the server and is not blamed on it;
  // its return brings the connection back without a press.
  const checked = state.checks.length
  state.lost = true
  await page
    .locator('#status.is-interrupted #status-text', { hasText: 'Нет сети' })
    .waitFor()
  assert.equal(state.checks.length, checked)
  assert.equal(await page.locator('#orb-label').textContent(), 'Отключиться')
  await shot('home-no-network', 800)
  state.lost = false
  await page.locator('#status:not(.is-interrupted) .status-timer').waitFor()
  assert.equal(await page.locator('#status-note').count(), 0)

  // The core is lost while the connection is still wanted: no "connecting", no timer.
  await state.run(false)
  await emit('abysse://core-interrupted', {
    id: '7',
    source: 'service',
  })
  await page.locator('#status.is-interrupted').waitFor()
  assert.equal(await orb.getAttribute('aria-pressed'), 'false')
  assert.equal(await status.locator('.status-timer').count(), 0)
  await page.locator('.status-note').waitFor()
  assert.equal(await routeNote.count(), 0)
  await shot('cp2-home-interrupted')

  // "Connect" brings the core back in the mode that is still wanted instead of switching the
  // tunnel off; the core observed again ends the incident.
  assert.equal(await page.locator('#orb-label').textContent(), 'Подключиться')
  const patched = calls('patch_verge_config').length
  await orb.click()
  await page.locator('#status:not(.is-interrupted)').waitFor()
  await status.locator('.status-timer').waitFor()
  assert.equal(calls('restart_core').length, 1)
  assert.equal(calls('patch_verge_config').length, patched)

  // The narrow window keeps the controls reachable.
  await page.setViewportSize({ width: 940, height: 640 })
  await orb.click({ trial: true })
  await card.click({ trial: true })
  await shot('cp2-home-narrow')

  assert.deepEqual(pageErrors, [])
})

test('Home without a subscription never claims a connection', {
  timeout: 180000,
}, async (t) => {
  // The state an earlier version's service setup left: the tunnel on, no subscription.
  const backend = await homeBackend({ subscription: false, tun: true })
  const { state } = backend
  const { page, origin, pageErrors } = await openSyntheticWebview(
    t,
    backend,
    process.env.ORBITA_DIST,
  )
  const shots = process.env.ORBITA_SHOTS
  const shot = async (name, settle = 1200) => {
    if (!shots) return
    await page.waitForTimeout(settle)
    await page.screenshot({ path: `${shots}/${name}.png` })
  }
  state.run = async (running) => {
    state.running = running
    await page.evaluate(
      (message) =>
        window.__TAURI_INTERNALS__.invoke('plugin:event|emit', message),
      {
        event: 'verge://run-state-changed',
        payload: await backend.invoke('get_runtime_state'),
      },
    )
  }
  await page.goto(origin + '/')

  const orb = page.locator('.page-home .orb')
  const status = page.locator('#status')
  await page
    .locator('#status.is-warning #status-text', {
      hasText: 'Нет подписки: трафик идёт напрямую',
    })
    .waitFor()
  assert.equal(await orb.getAttribute('aria-pressed'), 'false')
  assert.equal(await orb.isDisabled(), false)
  assert.equal(await page.locator('#orb-label').textContent(), 'Отключиться')
  assert.equal(await status.locator('.status-timer').count(), 0)
  await page.locator('#status-note').waitFor()
  assert.deepEqual(state.checks, [])
  await shot('home-no-subscription-tun', 9000)

  // The button turns the tunnel off; then it waits for a subscription.
  await orb.click()
  await page
    .locator('#status:not(.is-warning) #status-text', { hasText: 'Не подключено' })
    .waitFor()
  assert.equal(state.verge.enable_tun_mode, false)
  await page.locator('#server-name', { hasText: 'Добавить подписку' }).waitFor()
  await page.waitForFunction(() =>
    document.querySelector('.page-home .orb')?.hasAttribute('disabled'),
  )
  await shot('home-no-subscription-off')

  assert.deepEqual(pageErrors, [])
})

test('The Home button turns on the system proxy alone when set to', {
  timeout: 180000,
}, async (t) => {
  const backend = await homeBackend({ core: true, mainSwitch: 'system_proxy' })
  const { state } = backend
  const { page, origin, pageErrors } = await openSyntheticWebview(
    t,
    backend,
    process.env.ORBITA_DIST,
  )
  const shots = process.env.ORBITA_SHOTS
  state.run = async (running) => {
    state.running = running
    await page.evaluate(
      (message) =>
        window.__TAURI_INTERNALS__.invoke('plugin:event|emit', message),
      {
        event: 'verge://run-state-changed',
        payload: await backend.invoke('get_runtime_state'),
      },
    )
  }
  await page.goto(origin + '/')

  const orb = page.locator('.page-home .orb')
  await page.locator('#status-text', { hasText: 'Не подключено' }).waitFor()
  assert.equal(await page.locator('#proxy-note').count(), 0)
  await orb.click()
  await page.waitForFunction(
    () =>
      document
        .querySelector('.page-home .orb')
        ?.getAttribute('aria-pressed') === 'true',
  )
  const patches = () =>
    state.calls
      .filter((call) => call.command === 'patch_verge_config')
      .map((call) => call.payload)
  assert.deepEqual(patches(), [
    { enable_tun_mode: false, enable_system_proxy: true },
  ])
  // Connected by the server's answer, and the screen says what this way in does not cover.
  assert.deepEqual(state.checks, [nodeNames[0]])
  await page.locator('#proxy-note').waitFor()
  if (shots) {
    await page.waitForTimeout(9000)
    await page.screenshot({ path: shots + '/home-system-proxy.png' })
  }

  await orb.click()
  await page.locator('#status-text', { hasText: 'Не подключено' }).waitFor()
  assert.deepEqual(patches()[1], {
    enable_tun_mode: false,
    enable_system_proxy: false,
  })
  assert.equal(await page.locator('#proxy-note').count(), 0)

  assert.deepEqual(pageErrors, [])
})

test('The session timer counts from when the connection came up', {
  timeout: 120000,
}, async (t) => {
  // A silent start: the tunnel has carried traffic for 37 minutes when the window
  // first opens, and the backend kept that moment.
  const backend = await homeBackend({ tun: true })
  const { state } = backend
  const started = new Date(Date.now() - 37 * 60000).toISOString()
  const stand = {
    ...backend,
    invoke: async (command, args) =>
      command === 'get_connection_since'
        ? started
        : backend.invoke(command, args),
  }
  const { page, origin, pageErrors } = await openSyntheticWebview(
    t,
    stand,
    process.env.ORBITA_DIST,
  )
  const emit = (event, payload) =>
    page.evaluate(
      (message) =>
        window.__TAURI_INTERNALS__.invoke('plugin:event|emit', message),
      { event, payload },
    )
  state.run = async (running) => {
    state.running = running
    await emit(
      'verge://run-state-changed',
      await backend.invoke('get_runtime_state'),
    )
  }
  await page.goto(origin + '/')
  const timer = page.locator('#status .status-timer')
  const minutes = async () => {
    const [hours, mins] = (await timer.textContent()).split(':').map(Number)
    return hours * 60 + mins
  }
  await timer.waitFor()
  const shown = await minutes()
  assert.ok(shown >= 37, `counts from the start: ${await timer.textContent()}`)

  // A drop this window saw: the session starts again when the server answers.
  await state.run(false)
  await timer.waitFor({ state: 'detached' })
  await state.run(true)
  await timer.waitFor()
  assert.equal(
    await minutes(),
    0,
    `a new session: ${await timer.textContent()}`,
  )
  assert.deepEqual(pageErrors, [])
})
