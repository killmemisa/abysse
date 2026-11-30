import assert from 'node:assert/strict'
import process from 'node:process'
import { test } from 'node:test'

import { syntheticBackend } from './modules-ui-fixture.mjs'
import { openSyntheticWebview } from './production-webview.mjs'

const connection = (id, host, app, node, download) => ({
  id,
  metadata: {
    network: 'tcp',
    type: 'Tun',
    host,
    sourceIP: '198.18.0.1',
    sourcePort: String(50000 + Number(id)),
    destinationPort: '443',
    destinationIP: `203.0.113.${id}`,
    process: app,
  },
  upload: download / 10,
  download,
  start: new Date(Date.now() - Number(id) * 60000).toISOString(),
  chains: [node, 'Abysse'],
  rule: 'DOMAIN-SUFFIX',
  rulePayload: host.split('.').slice(-2).join('.'),
})
const snapshot = (items) => ({
  downloadTotal: 5 * 2 ** 20,
  uploadTotal: 2 ** 20,
  connections: items,
})
const first = [
  connection('1', 'video.example.com', 'chrome.exe', '🇩🇪 Germany | Frankfurt-1', 4096),
  connection('2', 'api.telegram.example', 'Telegram.exe', '🇱🇻 Latvia | Riga-1', 2048),
  connection('3', 'cdn.example.net', 'chrome.exe', 'DIRECT', 1024),
]

test('Connections lists what the core reports and acts on it', {
  timeout: 180000,
}, async (t) => {
  const shell = syntheticBackend()
  const stream = { channel: null, index: 0 }
  const calls = []
  const backend = {
    invoke: async (command, args) => {
      if (command === 'plugin:mihomo|ws_connections') {
        const channel = args.onMessage
        stream.channel =
          typeof channel === 'object'
            ? channel.id
            : Number(String(channel).split(':')[1])
        stream.index = 0
        return 1
      }
      if (
        command === 'plugin:mihomo|close_connection' ||
        command === 'plugin:mihomo|close_all_connections' ||
        command === 'plugin:clipboard-manager|write_text'
      ) {
        calls.push({ command, ...args })
        return null
      }
      return shell.invoke(command, args)
    },
  }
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
  // The core pushes whole snapshots; speeds come from the difference between two of them.
  const push = async (items) => {
    await page.evaluate(
      ({ id, index, message }) =>
        window.__TAURI_INTERNALS__.runCallback(id, { message, index }),
      { id: stream.channel, index: stream.index++, message: snapshot(items) },
    )
  }
  const rowCount = (count) =>
    page.waitForFunction(
      (expected) =>
        document.querySelectorAll('.page-connections .crow').length ===
        expected,
      count,
    )
  await page.goto(origin + '/connections')
  const view = page.locator('.page-connections')
  await view.locator('.empty').waitFor()
  await page.waitForFunction(() => window.syntheticResponses['plugin:mihomo|ws_connections'])

  await push(first)
  await rowCount(3)
  await page.waitForTimeout(1100)
  await push(
    first.map((item) => ({ ...item, download: item.download + 300 * 1024 })),
  )
  await view.locator('.speed-cell b').first().waitFor()
  const tabs = view.locator('.stat-tab')
  assert.match(await tabs.nth(0).textContent(), /^3/)
  assert.match(await tabs.nth(1).textContent(), /^0/)
  const rows = view.locator('.crow')
  await rows
    .filter({ hasText: 'video.example.com' })
    .getByText('Германия · Frankfurt-1')
    .waitFor()
  await shot('cp2-connections', 9000)

  const search = view.locator('.search input')
  await search.fill('tele')
  await rowCount(1)
  await search.fill('')
  await rowCount(3)
  await view.locator('.thead .th').first().click()
  await page.waitForFunction(
    () =>
      document
        .querySelector('.page-connections .crow .host')
        ?.textContent.includes('api.telegram.example'),
  )

  // The drawer shows the route the core reports for the connection.
  await rows.filter({ hasText: 'video.example.com' }).click()
  const drawer = view.locator('.drawer')
  await drawer.getByText('DOMAIN-SUFFIX (example.com)').waitFor()
  await drawer.getByText('Германия · Frankfurt-1').waitFor()
  await shot('cp2-connections-drawer')
  await drawer.locator('.drawer-foot .btn-ghost').click()
  await drawer.locator('.btn-danger').click()
  await page.waitForFunction(
    () => window.syntheticResponses['plugin:mihomo|close_connection'],
  )
  assert.deepEqual(
    calls.map(({ command }) => command),
    ['plugin:clipboard-manager|write_text', 'plugin:mihomo|close_connection'],
  )
  assert.equal(calls[0].text, 'video.example.com')
  assert.equal(Object.values(calls[1]).includes('1'), true)

  // The row leaves when the core stops reporting it.
  await push(first.slice(1))
  await rowCount(2)
  await drawer.waitFor({ state: 'hidden' })
  assert.match(await tabs.nth(1).textContent(), /^1/)

  // A paused list keeps what was on screen until it is resumed.
  const pause = view.locator('.head-actions .icon-only')
  await pause.click()
  await page.waitForTimeout(1100)
  await push(first.slice(2))
  await page.waitForTimeout(600)
  assert.equal(await rows.count(), 2)
  await pause.click()
  await rowCount(1)

  await tabs.nth(1).click()
  await rowCount(2)
  await tabs.nth(0).click()
  await rowCount(1)
  await view.locator('.head-actions .btn').last().click()
  await page.waitForFunction(
    () => window.syntheticResponses['plugin:mihomo|close_all_connections'],
  )

  await page.setViewportSize({ width: 940, height: 640 })
  await rows.first().click({ trial: true })
  await shot('cp2-connections-narrow')
  assert.deepEqual(pageErrors, [])
})
