import assert from 'node:assert/strict'
import process from 'node:process'
import { test } from 'node:test'

import { syntheticBackend } from './modules-ui-fixture.mjs'
import { openSyntheticWebview } from './production-webview.mjs'

const nodes = ['🇱🇻 Latvia | Riga-1', '🇺🇸 United States']
const checks = [
  ['geoIp', 'geoip/cloudflare', 'Cloudflare'],
  ['geoIp', 'geoip/ipinfo', 'ipinfo.io'],
  ['platforms', 'platforms/youtube', 'YouTube'],
  ['platforms', 'platforms/chatgpt', 'ChatGPT'],
  ['cdn', 'cdn/cloudflare', 'Cloudflare CDN'],
  ['availability', 'availability/google-search', 'Google Search'],
  ['ai', 'ai/openai', 'OpenAI API'],
  ['ai', 'ai/gemini-web', 'Gemini'],
].map(([group, service, name]) => ({ group, service, name }))
const nameOf = (service) =>
  checks.find((check) => check.service === service)?.name ?? 'IPv4'
const row = (group, service, verdict, extra = {}) => ({
  group,
  service,
  name: nameOf(service),
  family: null,
  country: null,
  value: null,
  verdict,
  reason: null,
  httpStatus: null,
  ...extra,
})
// Recorded outcome of a run through an artificial node: IPv4 answers, IPv6 does not.
const answers = [
  row('exit', 'exit/address', 'established', {
    family: 'v4',
    value: '203.0.113.24',
  }),
  row('exit', 'exit/address', 'noAnswer', { family: 'v6', reason: 'noIpv6' }),
  row('geoIp', 'geoip/cloudflare', 'established', {
    family: 'v4',
    country: 'US',
  }),
  row('geoIp', 'geoip/ipinfo', 'established', { family: 'v4', country: 'CA' }),
  row('platforms', 'platforms/youtube', 'established', { country: 'US' }),
  row('platforms', 'platforms/chatgpt', 'unknown', {
    reason: 'rateLimited',
    httpStatus: 429,
  }),
  row('cdn', 'cdn/cloudflare', 'established', { country: 'DE', value: 'FRA' }),
  row('availability', 'availability/google-search', 'blockedForAddress', {
    reason: 'captcha',
  }),
  row('ai', 'ai/openai', 'available'),
  row('ai', 'ai/gemini-web', 'refusedByRegion', { country: 'RU' }),
]
const majority = { country: 'US', agreeing: 2, total: 3 }

test('Region check asks every service on demand and groups what was established', {
  timeout: 180000,
}, async (t) => {
  const shell = syntheticBackend()
  const run = { requests: [], cancels: 0, next: null, hold: null }
  const live = {}
  const backend = {
    invoke: async (command, args) => {
      switch (command) {
        case 'get_region_check_targets':
          return { profileUid: 'A', nodes, unavailable: null, checks }
        case 'run_region_check': {
          run.requests.push(args.request)
          const outcome = run.next ?? {
            rows: answers,
            stopped: null,
            summary: majority,
          }
          const streamed = outcome.streamed ?? outcome.rows
          for (const [index, message] of streamed.entries())
            await live.page.evaluate(
              ({ id, payload }) =>
                window.__TAURI_INTERNALS__.runCallback(id, payload),
              { id: args.onRow.id, payload: { message, index } },
            )
          await run.hold
          return {
            profileUid: args.request.profileUid,
            node: args.request.node,
            finishedAt: '2026-11-14T02:30:00+03:00',
            rows: outcome.rows,
            stopped: outcome.stopped,
            evidence: outcome.stopped ? null : 'connectionObserved',
            summary: outcome.summary,
          }
        }
        case 'cancel_region_check':
          run.cancels += 1
          return null
        case 'get_region_exits':
          return []
        default:
          return shell.invoke(command, args)
      }
    },
  }
  const opened = await openSyntheticWebview(t, backend, process.env.ORBITA_DIST)
  const page = opened.page
  live.page = page
  const shots = process.env.ORBITA_SHOTS
  await page.goto(opened.origin + '/')
  await page.getByRole('link', { name: 'Проверка региона' }).click()
  const view = page.locator('.page-region')
  const server = view.getByRole('combobox', { name: 'Сервер' })
  const subscription = view.getByRole('combobox', { name: 'Подписка' })
  // The selects are listboxes in the top layer: open one, then pick an option by its label.
  const pick = async (combo, list, name) => {
    await combo.click()
    await page.getByRole('listbox', { name: list }).getByRole('option', { name, exact: true }).click()
  }
  const start = view.getByRole('button', { name: 'Проверить', exact: true })
  const summary = view.locator('.region-summary')
  const foot = view.locator('.region-foot')
  const service = (id) => view.locator(`.region-row[data-service="${id}"]`)

  // Opening the screen checks nothing, and there is nothing to pick but the server.
  await view.locator('.empty').waitFor()
  await server.click()
  const serverList = page.getByRole('listbox', { name: 'Сервер' })
  await serverList.getByRole('option').nth(1).waitFor()
  assert.equal(run.requests.length, 0)
  assert.deepEqual(
    await serverList.getByRole('option').locator('strong').allTextContents(),
    ['Латвия · Riga-1', 'США'],
  )
  await page.keyboard.press('Escape')
  assert.equal(await view.getByRole('button', { name: 'ChatGPT' }).count(), 0)
  assert.match(
    await view.locator('[role="status"]').first().innerText(),
    /все сервисы из скриптов ipregion \(8\)/,
  )

  // Another subscription has no nodes in the core: the run is not offered.
  await pick(subscription, 'Подписка', 'Профиль B')
  assert.equal(await start.isDisabled(), true)
  await pick(subscription, 'Подписка', 'Профиль A')
  await pick(server, 'Сервер', 'США')

  // Rows show up as they come; the rest wait for their answer.
  let release
  run.hold = new Promise((resolve) => (release = resolve))
  run.next = {
    rows: answers,
    streamed: answers.slice(0, 5),
    stopped: null,
    summary: majority,
  }
  await start.click()
  await view.locator('.region-progress').waitFor()
  assert.deepEqual(run.requests, [{ profileUid: 'A', node: nodes[1] }])
  await page.waitForFunction(() =>
    document
      .querySelector('.region-headline')
      ?.textContent?.includes('Проверено 3 из 8'),
  )
  assert.match(await service('platforms/chatgpt').innerText(), /Проверяется/)
  release()
  await foot.waitFor()
  run.hold = null

  assert.match(
    await summary.innerText(),
    /Сайты видят: Соедин[её]нные Штаты[\s\S]*Совпадают 2 из 3[\s\S]*IPv4[\s\S]*203\.0\.113\.24[\s\S]*IPv6[\s\S]*нет IPv6/,
  )
  assert.equal(await view.locator('.region-progress').count(), 0)
  assert.deepEqual(
    await view
      .locator('.region-group')
      .evaluateAll((groups) => groups.map((group) => group.dataset.group)),
    ['geoIp', 'platforms', 'cdn', 'availability', 'ai'],
  )
  const geoIp = view.locator('.region-group[data-group="geoIp"]')
  assert.match(
    await geoIp.locator('.thead').innerText(),
    /IPv4[\s\S]*IPv6 — нет адреса/,
  )
  assert.match(
    await service('geoip/cloudflare').innerText(),
    /Соедин[её]нные Штаты/,
  )
  assert.match(
    await service('geoip/ipinfo').innerText(),
    /ipinfo\.io[\s\S]*Канада/,
  )
  // A CDN edge keeps its place next to the country it is in.
  assert.match(
    await service('cdn/cloudflare').innerText(),
    /Германия[\s\S]*FRA/,
  )
  assert.match(
    await service('platforms/chatgpt').innerText(),
    /Не определить[\s\S]*Слишком много запросов · HTTP 429/,
  )
  assert.match(
    await service('availability/google-search').innerText(),
    /Блокирует адрес[\s\S]*Требует капчу/,
  )
  assert.match(await service('ai/openai').innerText(), /Доступен/)
  assert.match(
    await service('ai/gemini-web').innerText(),
    /Недоступен в регионе[\s\S]*Страна: Россия/,
  )
  assert.equal(await service('ai/openai').locator('.flag').count(), 0)
  assert.match(
    await foot.innerText(),
    /США[\s\S]*Маршрут подтверждён/,
  )
  if (shots) {
    await page.waitForTimeout(8000)
    await page.screenshot({ path: `${shots}/region-v2.png`, fullPage: true })
  }

  // Rows of a run whose route moved are not attributed to the server.
  run.next = {
    rows: answers.slice(0, 4),
    stopped: 'routeChanged',
    summary: null,
  }
  await start.click()
  await view.locator('.region-summary.is-unconfirmed').waitFor()
  assert.match(
    await foot.innerText(),
    /не относятся к серверу[\s\S]*другой сервер/,
  )
  assert.match(await summary.innerText(), /Итог не подведён/)
  assert.match(await service('ai/openai').innerText(), /Не проверено/)

  // A run in progress can be cancelled; the screen waits for the backend's answer.
  run.hold = new Promise((resolve) => (release = resolve))
  run.next = { rows: [], stopped: 'cancelled', summary: null }
  await start.click()
  await view.getByRole('button', { name: 'Отменить' }).click()
  await page.waitForFunction(
    () => window.syntheticResponses.cancel_region_check,
  )
  assert.equal(run.cancels, 1)
  release()
  await start.waitFor()
  assert.match(await foot.innerText(), /проверка отменена/)

  await page.setViewportSize({ width: 940, height: 640 })
  await start.click({ trial: true })
  assert.deepEqual(opened.pageErrors, [])
})
