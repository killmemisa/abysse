import assert from 'node:assert/strict'
import process from 'node:process'
import { test } from 'node:test'

import { syntheticBackend } from './modules-ui-fixture.mjs'
import { openSyntheticWebview } from './production-webview.mjs'

const entries = [
  ['info', '[TCP] 198.18.0.1:50112 --> video.example.com:443 match DomainSuffix(example.com) using Abysse[Germany | Frankfurt-1]'],
  ['info', '[DNS] video.example.com --> 198.18.0.12 from fake-ip pool'],
  ['warning', '[TCP] dial Abysse (match Match/) 198.18.0.1:50113 --> slow.example.net:443 error: i/o timeout'],
  ['info', '[UDP] 198.18.0.1:50990 --> api.telegram.example:443 match DomainKeyword(telegram) using Abysse[Latvia | Riga-1]'],
  ['error', 'Start TUN listening error: configure tun interface: access is denied'],
  ['info', 'Initial configuration complete, total time: 41ms'],
  ['info', '[DNS] cdn.example.net --> 203.0.113.7 from udp://1.1.1.1:53'],
  ['info', '[TCP] 198.18.0.1:50114 --> cdn.example.net:443 match GeoIP(private) using DIRECT'],
]

test('Logs shows the core journal and filters it', {
  timeout: 180000,
}, async (t) => {
  const shell = syntheticBackend()
  const stream = { channel: null, index: 0 }
  const copied = []
  const backend = {
    invoke: async (command, args) => {
      if (command === 'plugin:mihomo|ws_logs') {
        const channel = args.onMessage
        stream.channel =
          typeof channel === 'object'
            ? channel.id
            : Number(String(channel).split(':')[1])
        stream.index = 0
        return 1
      }
      // The journal the core wrote before the window subscribed.
      if (command === 'get_clash_logs') return []
      if (command === 'plugin:clipboard-manager|write_text') {
        copied.push(args.text)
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
  const push = async ([type, payload]) => {
    await page.evaluate(
      ({ id, index, message }) =>
        window.__TAURI_INTERNALS__.runCallback(id, { message, index }),
      { id: stream.channel, index: stream.index++, message: { type, payload } },
    )
  }
  const lineCount = (count) =>
    page.waitForFunction(
      (expected) =>
        document.querySelectorAll('.page-logs .line').length === expected,
      count,
    )
  await page.goto(origin + '/logs')
  const view = page.locator('.page-logs')
  await view.locator('.empty').waitFor()
  await page.waitForFunction(
    () => window.syntheticResponses['plugin:mihomo|ws_logs'],
  )

  for (const entry of entries) await push(entry)
  await lineCount(entries.length)
  assert.equal(await view.locator('.line.lvl-error').count(), 1)
  assert.equal(await view.locator('.line.lvl-warn').count(), 1)
  await shot('cp2-logs', 9000)

  const levels = view.getByRole('tab')
  await levels.nth(3).click()
  await lineCount(1)
  await view.locator('.line.lvl-error').getByText('access is denied').waitFor()
  await levels.nth(0).click()
  await lineCount(entries.length)

  const search = view.locator('.search input')
  await search.fill('DNS')
  await lineCount(2)
  assert.equal(await view.locator('.line mark').count(), 2)
  const buttons = view.locator('.head-actions .icon-only')
  await buttons.nth(1).click()
  await page.waitForFunction(
    () => window.syntheticResponses['plugin:clipboard-manager|write_text'],
  )
  assert.equal(copied.length, 1)
  assert.equal(copied[0].split('\n').length, 2)
  assert.match(copied[0], /cdn\.example\.net --> 203\.0\.113\.7/)
  await search.fill('nothing like this')
  await view.locator('.empty').waitFor()
  await search.fill('')
  await lineCount(entries.length)

  // Clearing empties the journal; the pause button reports the stream state.
  await buttons.nth(2).click()
  await view.locator('.empty').waitFor()
  await buttons.nth(0).click()
  assert.equal(await buttons.nth(0).getAttribute('aria-pressed'), 'true')
  await buttons.nth(0).click()
  assert.equal(await buttons.nth(0).getAttribute('aria-pressed'), 'false')

  await page.setViewportSize({ width: 940, height: 640 })
  await levels.nth(4).click({ trial: true })
  await shot('cp2-logs-narrow')
  assert.deepEqual(pageErrors, [])
})
