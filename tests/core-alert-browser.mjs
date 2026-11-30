import assert from 'node:assert/strict'
import process from 'node:process'
import { test } from 'node:test'

import { openSyntheticWebview } from './production-webview.mjs'

const view = {
  incident: '7',
  title: 'VPN-соединение прервано',
  lines: ['Состояние защиты уточняется.'],
  repeats: 1,
  at: Date.UTC(2026, 10, 13, 11, 32),
  language: 'ru',
  hue: 288,
  lightness: 78,
  open: 'Открыть Abysse',
  close: 'Закрыть',
}

test('the core interruption card renders what the backend sends and reports back', {
  timeout: 60000,
}, async (t) => {
  const calls = []
  const backend = {
    invoke: (command, args) => {
      calls.push({ command, ...args })
      return null
    },
  }
  const { page, origin, pageErrors } = await openSyntheticWebview(
    t,
    backend,
    process.env.ALERT_DIST,
  )
  const sent = (command) => calls.filter((call) => call.command === command)
  await page.setViewportSize({ width: 372, height: 200 })
  await page.addInitScript((initial) => {
    window.__ABYSSE_CORE_ALERT__ = initial
  }, view)
  await page.goto(origin + '/alert.html')

  const card = page.locator('#core-alert')
  await card.waitFor()
  assert.equal(await card.locator('.alert-title').textContent(), view.title)
  assert.deepEqual(await card.locator('.alert-lines span').allTextContents(), [
    'Состояние защиты уточняется.',
  ])
  assert.equal(await card.locator('.alert-repeats').isHidden(), true)
  assert.match(await card.locator('.alert-time').textContent(), /^\d{2}:\d{2}$/)
  await page.waitForFunction(() => window.syntheticResponses.core_alert_ready)
  const first = sent('core_alert_ready')[0]
  assert.equal(first.incident, '7')
  const box = await card.boundingBox()
  assert.equal(first.height, Math.ceil(box.height))
  // The window is exactly as wide as the card; nothing may scroll.
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth),
    372,
  )

  // The assessment arrives and repeats join: the same card changes in place.
  const reports = sent('core_alert_ready').length
  await page.evaluate((next) => window.__abysseCoreAlert.update(next), {
    ...view,
    lines: [
      'Kill switch выключен: без ядра приложения выходят в интернет напрямую.',
      'Ядро снова запущено.',
    ],
    repeats: 3,
  })
  assert.equal(await card.locator('.alert-lines span').count(), 2)
  assert.equal(await card.locator('.alert-repeats').textContent(), '×3')
  await page.waitForFunction(
    (count) => window.syntheticResponses.core_alert_ready > count,
    reports,
  )
  const grown = sent('core_alert_ready').at(-1)
  assert.ok(grown.height > first.height)
  if (process.env.ALERT_SCREENSHOT) {
    await page.setViewportSize({ width: 372, height: grown.height })
    await page.screenshot({ path: process.env.ALERT_SCREENSHOT })
  }

  // A click opens the connection state exactly once.
  await card.locator('.alert-open').click()
  await page.waitForFunction(() => window.syntheticResponses.core_alert_close)
  await card.locator('.alert-open').click({ force: true }).catch(() => {})
  assert.deepEqual(sent('core_alert_close'), [
    { command: 'core_alert_close', incident: '7', open: true },
  ])

  // The close button dismisses without opening anything.
  calls.length = 0
  await page.reload()
  await card.waitFor()
  await card.locator('.alert-close').click()
  await page.waitForFunction(() => window.syntheticResponses.core_alert_close)
  assert.deepEqual(sent('core_alert_close'), [
    { command: 'core_alert_close', incident: '7', open: false },
  ])
  assert.deepEqual(pageErrors, [])
})
