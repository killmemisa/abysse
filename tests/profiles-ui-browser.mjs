import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import process from 'node:process'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import { openSyntheticWebview } from './production-webview.mjs'
import { profileBackend } from './profiles-ui-fixture.mjs'

test('Orbita subscriptions through the production router and synthetic native boundary', {
  timeout: 120000,
}, async (t) => {
  const backend = profileBackend()
  const { page, origin, pageErrors } = await openSyntheticWebview(
    t,
    backend,
    process.env.PROFILES_DIST,
  )
  const shots = process.env.ORBITA_SHOTS
  const shot = async (name, settle = 1200) => {
    if (!shots) return
    await page.waitForTimeout(settle)
    await page.screenshot({ path: `${shots}/${name}.png` })
  }
  const calls = (command) =>
    backend.calls.filter((call) => call.command === command)
  const card = (uid) => page.locator('article[data-profile-uid="' + uid + '"]')
  const action = (uid, name) =>
    card(uid).locator('[data-action="' + name + '"]')
  const dialog = page.getByRole('dialog')
  const portals = page.getByRole('link', { name: 'Подписки', exact: true })
  const save = () =>
    dialog.getByRole('button', { name: 'Сохранить', exact: true }).click()
  const cancel = () =>
    dialog.getByRole('button', { name: 'Отмена', exact: true }).click()
  const pageLogs = []
  page.on('console', (message) => pageLogs.push(message.text()))

  async function nextCall(command, previous, match = () => true) {
    const end = Date.now() + 5000
    while (Date.now() < end) {
      const received = calls(command).slice(previous).find(match)
      if (received) return received
      await delay(15)
    }
    assert.fail('No matching command: ' + command + ' after ' + previous)
  }
  async function menuAction(uid, name) {
    await action(uid, 'more').click()
    await page
      .getByRole('menuitem')
      .and(page.locator('[data-action="' + name + '"]'))
      .click()
  }
  async function confirmCurrent(uid) {
    await page
      .locator('article[data-profile-uid="' + uid + '"][data-active="true"]')
      .waitFor()
    assert.equal(await page.locator('article[data-active="true"]').count(), 1)
  }
  async function openModules(uid) {
    await menuAction(uid, 'modules')
    await page
      .locator('#page-routing article[data-service="youtube"]')
      .waitFor()
    assert.equal(await page.locator('#rt-sub').getAttribute('value'), uid)
  }
  async function confirmLink(request, accepted) {
    backend.control.pendingLink = request
    const before = calls('answer_deep_link_import').length
    await page.evaluate(() =>
      window.__TAURI_INTERNALS__.invoke('plugin:event|emit', {
        event: 'verge://notice-message',
        payload: ['import_sub_url::confirm', ''],
      }),
    )
    await dialog.getByText(request.url, { exact: true }).waitFor()
    assert.equal(calls('answer_deep_link_import').length, before)
    await dialog
      .getByRole('button', {
        name: accepted ? 'Импортировать' : 'Отмена',
        exact: true,
      })
      .click()
    const answer = await nextCall('answer_deep_link_import', before)
    assert.equal(answer.id, request.id)
    assert.equal(answer.accept, accepted)
    await dialog.waitFor({ state: 'hidden' })
  }

  const menuItem = (name) =>
    page.getByRole('menuitem').and(page.locator('[data-action="' + name + '"]'))

  await page.goto(origin + '/logs')
  await portals.click()
  await confirmCurrent('A')
  assert.equal(new URL(page.url()).pathname, '/profile')
  assert.equal(await page.locator('article[data-profile-uid]').count(), 2)
  assert.equal(await page.locator('.sub-list article').count(), 1)
  assert.equal(await card('B').getAttribute('class'), 'sub-row')
  // The provider's announcement and support link come with the subscription's last update.
  assert.equal(
    await card('A').locator('[data-announce]').innerText(),
    'Сервер в Амстердаме на обслуживании до 06:00.\nОстальные работают.',
  )
  const supportOpened = calls('plugin:opener|open_url').length
  await action('A', 'support').click()
  assert.equal(
    (await nextCall('plugin:opener|open_url', supportOpened)).url,
    'https://a.profiles.test/support',
  )
  assert.equal(await action('B', 'support').count(), 0)
  // Outside batch mode a card is not a drag source, so it gets no button role.
  for (const uid of ['A', 'B']) {
    assert.equal(await card(uid).getAttribute('role'), null)
    assert.equal(await card(uid).getAttribute('tabindex'), null)
  }
  // Two nodes and one group in the synthetic routing inventory of A.
  await card('A')
    .locator('.fact')
    .filter({ hasText: 'Серверы' })
    .getByText('2', { exact: true })
    .waitFor()
  if (process.env.PROFILES_SCREENSHOT) {
    await page.evaluate(() => document.fonts.ready)
    await page.screenshot({
      path: process.env.PROFILES_SCREENSHOT,
      animations: 'disabled',
    })
  }
  // The page's buttons at rest and under the pointer.
  await shot('profiles-page')
  for (const [name, button] of [
    ['use', action('B', 'use')],
    ['update', action('A', 'update')],
    ['update-all', page.locator('#update-all')],
    [
      'edit',
      page.locator('[data-extension="Merge"] [data-action="edit-file"]'),
    ],
    ['more', action('B', 'more')],
  ]) {
    await button.hover()
    await shot(`profiles-${name}-hover`, 400)
  }
  await page.mouse.move(1, 1)
  await openModules('B')
  await page
    .locator('article[data-service="youtube"]')
    .getByText('По правилам подписки', { exact: true })
    .waitFor()
  assert.equal(calls('patch_profiles_config').length, 0)
  await portals.click()
  await confirmCurrent('A')
  await openModules('A')
  await page
    .locator('article[data-service="youtube"]')
    .getByText('Германия · Berlin 2', { exact: true })
    .waitFor()
  await portals.click()
  t.diagnostic(
    'Real /profile shell; two subscriptions; opening the inactive subscription’s modules selects its UID without activation.',
  )

  let complete
  let beforeSwitch = calls('patch_profiles_config').length
  backend.control.pauseSwitch = new Promise((resolve) => {
    complete = resolve
  })
  backend.control.switchOutcome = {
    status: 'invalid',
    kind: 'coreRejected',
    message: 'Тестовый отказ переключения',
  }
  await action('B', 'use').click()
  await nextCall('patch_profiles_config', beforeSwitch)
  await confirmCurrent('A')
  assert.equal(await card('B').getAttribute('data-active'), 'false')
  await shot('profiles-use-disabled', 400)
  complete()
  await page.waitForFunction(
    (n) => (window.syntheticResponses.patch_profiles_config ?? 0) === n,
    beforeSwitch + 1,
  )
  await confirmCurrent('A')
  assert.equal(backend.profiles.current, 'A')

  beforeSwitch = calls('patch_profiles_config').length
  backend.control.pauseSwitch = new Promise((resolve) => {
    complete = resolve
  })
  await action('B', 'use').click()
  await nextCall('patch_profiles_config', beforeSwitch)
  await confirmCurrent('A')
  complete()
  await confirmCurrent('B')
  assert.equal(backend.profiles.current, 'B')
  await openModules('A')
  await page
    .locator('article[data-service="youtube"]')
    .getByText('Германия · Berlin 2', { exact: true })
    .waitFor()
  await portals.click()
  await confirmCurrent('B')
  t.diagnostic(
    'Delayed rejected and valid switches kept A active until the valid response. B activation preserved the independent A module override.',
  )

  const b = () => backend.profiles.items.find((item) => item.uid === 'B')
  const options = structuredClone(b().option)
  const beforeUpdate = calls('update_profile').length
  const beforePatch = calls('patch_profile').length
  backend.control.failUpdate = {
    code: 'SUBSCRIPTION_PROXY_REQUIRED',
    detail: 'VPN недоступен',
  }
  await action('B', 'update').click()
  const attempted = await nextCall('update_profile', beforeUpdate)
  assert.equal(attempted.index, 'B')
  assert.equal(attempted.directOnce, false)
  assert.equal(attempted.option, null)
  const directRetry = page.getByRole('button', {
    name: 'Обновить напрямую', exact: true,
  })
  await directRetry.waitFor()
  assert.equal(calls('update_profile').length, beforeUpdate + 1)
  await directRetry.click()
  const once = await nextCall('update_profile', beforeUpdate + 1)
  assert.equal(once.index, 'B')
  assert.equal(once.directOnce, true)
  assert.equal(once.option, null)
  await page.waitForFunction(
    (n) => window.syntheticResponses.update_profile >= n,
    beforeUpdate + 2,
  )
  await action('B', 'update').click()
  const normal = await nextCall('update_profile', beforeUpdate + 2)
  assert.equal(normal.directOnce, false)
  assert.equal(normal.option, null)
  assert.deepEqual(b().option, options)
  assert.equal(calls('patch_profile').length, beforePatch)
  const beforeAll = calls('update_profile').length
  await page.locator('#update-all').click()
  await nextCall('update_profile', beforeAll, (c) => c.index === 'A')
  await nextCall('update_profile', beforeAll, (c) => c.index === 'B')
  assert.ok(
    calls('update_profile')
      .slice(beforeAll)
      .every((c) => !c.directOnce),
  )
  // syntheticResponses restarts with every page load, the call log does not.
  let responseBase = 0
  const settled = () =>
    page.waitForFunction(
      (n) => (window.syntheticResponses.update_profile ?? 0) >= n,
      calls('update_profile').length - responseBase,
    )
  const routeFact = (uid, text) =>
    card(uid)
      .locator('.fact')
      .filter({ hasText: 'Маршрут обновления' })
      .getByText(text, { exact: true })
  await settled()
  // «VPN only»: the card names the route the settings chose, and its menu keeps
  // one update past the VPN. No card offers a choice of proxy any more.
  await routeFact('B', 'Только через VPN').waitFor()
  assert.equal(await page.locator('[data-action="update-menu"]').count(), 0)
  const beforeExplicit = calls('update_profile').length
  await action('B', 'more').click()
  const directItem = menuItem('direct-once')
  await directItem.getByText('Обновить напрямую', { exact: true }).waitFor()
  await directItem.getByText('Один раз, без VPN', { exact: true }).waitFor()
  assert.equal(await menuItem('update-proxy').count(), 0)
  await directItem.click()
  const explicit = await nextCall('update_profile', beforeExplicit)
  assert.equal(explicit.index, 'B')
  assert.equal(explicit.directOnce, true)
  assert.equal(explicit.option, null)
  assert.equal(explicit.route, 'direct')
  await settled()
  await action('A', 'more').click()
  await menuItem('direct-once').waitFor()
  await page.keyboard.press('Escape')

  // «Direct only»: every update goes without the VPN, so nothing extra is offered.
  backend.control.route = 'direct'
  await page.reload()
  const reloaded = Date.now()
  responseBase = calls('update_profile').length
  await confirmCurrent('B')
  await routeFact('B', 'Только напрямую').waitFor()
  await action('B', 'more').click()
  await menuItem('modules').waitFor()
  assert.equal(await menuItem('direct-once').count(), 0)
  await page.keyboard.press('Escape')
  const beforeDirect = calls('update_profile').length
  await action('B', 'update').click()
  const direct = await nextCall('update_profile', beforeDirect)
  assert.equal(direct.directOnce, false)
  assert.equal(direct.option, null)
  assert.equal(direct.route, 'direct')
  await settled()
  // The card's clock ticks every 30 s: a card mounted seconds before an update is behind it,
  // and the update must still read as past.
  await delay(Math.max(0, reloaded + 2500 - Date.now()))
  const beforeRow = calls('update_profile').length
  await action('A', 'update').click()
  await nextCall('update_profile', beforeRow, (c) => c.index === 'A')
  await settled()
  await card('A')
    .getByText(/обновлена несколько секунд назад/)
    .waitFor()
  assert.equal(await page.getByText(/через несколько секунд/).count(), 0)

  // «VPN first»: an update fetched past the VPN stays marked until the next one
  // gets through the VPN.
  backend.control.route = 'vpn_first'
  backend.control.vpnDead = true
  await page.reload()
  responseBase = calls('update_profile').length
  await confirmCurrent('B')
  await routeFact('B', 'Через VPN, иначе напрямую').waitFor()
  assert.equal(await page.locator('[data-past-vpn]').count(), 0)
  await action('B', 'more').click()
  await menuItem('modules').waitFor()
  assert.equal(await menuItem('direct-once').count(), 0)
  await page.keyboard.press('Escape')
  const beforeFirst = calls('update_profile').length
  await action('B', 'update').click()
  const vpnFirst = await nextCall('update_profile', beforeFirst)
  assert.equal(vpnFirst.index, 'B')
  assert.equal(vpnFirst.directOnce, false)
  assert.equal(vpnFirst.route, 'subscription, then direct')
  await settled()
  await card('B')
    .getByText(
      'Последний раз подписка обновилась без VPN: через VPN не получилось',
      { exact: true },
    )
    .waitFor()
  await action('A', 'update').click()
  await nextCall('update_profile', beforeFirst + 1, (c) => c.index === 'A')
  await settled()
  await card('A')
    .getByText('без VPN: через VPN не получилось', { exact: true })
    .waitFor()
  backend.control.vpnDead = false
  await action('B', 'update').click()
  await nextCall('update_profile', beforeFirst + 2, (c) => c.index === 'B')
  await settled()
  await card('B').locator('[data-past-vpn]').waitFor({ state: 'detached' })
  assert.equal(await page.locator('[data-past-vpn]').count(), 1)

  backend.control.route = 'vpn_only'
  await page.reload()
  responseBase = calls('update_profile').length
  await confirmCurrent('B')
  await routeFact('B', 'Только через VPN').waitFor()
  assert.deepEqual(b().option, options)
  assert.equal(calls('patch_profile').length, beforePatch)
  t.diagnostic(
    'VPN-only failure sent no direct retry until explicit consent; only that request used directOnce. Subsequent single and all-profile updates used the original policy.',
  )
  t.diagnostic(
    '«Только через VPN»: the menu of both cards keeps «Обновить напрямую · Один раз, без VPN», which sent one directOnce request. «Только напрямую» and «Через VPN, иначе напрямую» offer no such entry and their updates take the route of the settings. An update fetched past the VPN is marked on the current card and on the row until one gets through the VPN. No update dropdown, no proxy choice; stored settings unchanged.',
  )

  const beforeEdit = calls('patch_profile').length
  const secret = 'DO-NOT-SHOW-571'
  await action('B', 'edit').click()
  const name = dialog.locator('input[name="name"]')
  const renamed = 'Орбита B · резерв'
  await name.fill(renamed)
  // The settings choose how subscriptions update: the form has no proxy switches.
  assert.equal(
    await dialog.locator('#profile-core-proxy, #profile-system-proxy').count(),
    0,
  )
  backend.control.failPatch = {
    code: 'TEST_SAVE',
    detail:
      'Rejected https://updates.invalid/sub/' + secret + '?token=' + secret,
  }
  await save()
  await dialog.getByRole('alert').waitFor()
  assert.equal(await name.inputValue(), renamed)
  assert.equal(calls('patch_profile').length, beforeEdit + 1)
  assert.doesNotMatch(
    await dialog.getByRole('alert').innerText(),
    new RegExp(secret),
  )
  assert.doesNotMatch(pageLogs.join('\n'), new RegExp(secret))
  assert.notEqual(b().name, renamed)
  await save()
  await dialog.waitFor({ state: 'hidden' })
  await card('B').getByText(renamed, { exact: true }).first().waitFor()
  assert.equal(calls('patch_profile').at(-1).index, 'B')
  await page.reload()
  await confirmCurrent('B')
  await card('B').getByText(renamed, { exact: true }).first().waitFor()
  t.diagnostic(
    'A failed B parameter edit kept the form and hid the token. An explicit retry and reload confirmed the saved value and UID.',
  )

  await page.locator('#add-sub').click()
  const url = 'https://import.invalid/subscriptions/test-only'
  await page.locator('#import-url').fill(url)
  const imports = calls('import_profile').length
  await page.locator('#import-go').click()
  assert.equal((await nextCall('import_profile', imports)).url, url)
  const imported = backend.profiles.items.find((item) => item.url === url)
  await card(imported.uid).waitFor()
  await confirmCurrent('B')
  const yaml = 'proxies: []\nproxy-groups: []\nrules:\n  - MATCH,DIRECT\n'
  await page.locator('#add-file').click()
  await dialog.locator('input[type=file]').setInputFiles({
    name: 'Локальный стенд.yaml',
    mimeType: 'application/yaml',
    buffer: Buffer.from(yaml),
  })
  await dialog.locator('input[name=name]').inputValue()
  const creates = calls('create_profile').length
  await save()
  const created = await nextCall('create_profile', creates)
  assert.equal(created.item.type, 'local')
  assert.equal(created.item.name, 'Локальный стенд.yaml')
  assert.equal(created.fileData, yaml)
  const local = backend.profiles.items.find(
    (item) => item.name === created.item.name,
  )
  await card(local.uid).waitFor()
  assert.equal(await action(local.uid, 'update').count(), 0)
  await action(local.uid, 'more').click()
  assert.equal(
    await page
      .getByRole('menuitem')
      .and(page.locator('[data-action=qr]'))
      .count(),
    0,
  )
  await page.keyboard.press('Escape')
  const beforeLinkImport = calls('import_profile').length
  await confirmLink(
    { id: 51, name: 'Внешняя', url: 'https://outside.test/rejected' },
    false,
  )
  assert.equal(calls('import_profile').length, beforeLinkImport)
  await confirmLink(
    { id: 52, name: 'Внешняя', url: 'https://outside.test/approved' },
    true,
  )
  t.diagnostic(
    'Manual URL import, browser-selected local YAML with exact contents, type-specific tools, and cancel/accept for external links used native boundaries.',
  )

  const firstListed = () =>
    page.locator('.sub-list article').first().getAttribute('data-profile-uid')
  assert.equal(await card(local.uid).locator('.chip-pin').count(), 0)
  const patches = calls('patch_profile').length
  await action(local.uid, 'more').click()
  await shot('profiles-pin-menu', 400)
  await menuItem('pin').click()
  const pin = await nextCall('patch_profile', patches)
  assert.deepEqual([pin.index, pin.profile.pinned], [local.uid, true])
  await card(local.uid).locator('.chip-pin').waitFor()
  assert.equal(await firstListed(), local.uid)
  await confirmCurrent('B')
  await shot('profiles-pinned')

  const deletes = calls('delete_profile').length
  await menuAction('A', 'delete')
  await cancel()
  await card('A').waitFor()
  assert.equal(calls('delete_profile').length, deletes)
  for (const [tool, command, index] of [
    ['qr', null, null],
    ['edit-file', 'read_profile_file', 'A'],
    ['rules', 'read_profile_file', 'A-rules'],
    ['proxies', 'read_profile_file', 'A-proxies'],
    ['groups', 'read_profile_file', 'A-groups'],
    ['merge', 'read_profile_file', 'A-merge'],
    ['script', 'read_profile_file', 'A-script'],
  ]) {
    const count = command ? calls(command).length : 0
    await menuAction('A', tool)
    await dialog.waitFor()
    if (command) await nextCall(command, count, (c) => c.index === index)
    else await dialog.locator('svg[width="256"]').waitFor()
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
  }
  const runtimeReads = calls('get_runtime_yaml').length
  await menuAction('B', 'runtime')
  await dialog.waitFor()
  await nextCall('get_runtime_yaml', runtimeReads)
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  for (const id of ['Merge', 'Script']) {
    const count = calls('read_profile_file').length
    await page.locator('[data-extension="' + id + '"]').getByRole('button', { name: /Редактировать|Изменить/ }).click()
    await nextCall('read_profile_file', count, (c) => c.index === id)
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
  }
  async function drag(from, to) {
    const start = await from.boundingBox()
    const end = await to.boundingBox()
    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2)
    await page.mouse.down()
    await page.mouse.move(end.x + end.width / 2, end.y + end.height - 4, {
      steps: 16,
    })
    await page.mouse.up()
  }
  const reorders = calls('reorder_profile').length
  await drag(card('A').locator('.sub-row-icon'), card(imported.uid))
  await delay(300)
  assert.equal(calls('reorder_profile').length, reorders)
  await page.locator('#profile-tools').click()
  await page.getByText('Пакетные операции', { exact: true }).click()
  // The closing menu keeps its invisible backdrop until the fade ends.
  await page.locator('.MuiPopover-root').waitFor({ state: 'detached' })
  // The pinned and the rest are sorted apart.
  await drag(card('A').locator('.sub-grip'), card(local.uid))
  await delay(300)
  assert.equal(calls('reorder_profile').length, reorders)
  assert.equal(await firstListed(), local.uid)
  await drag(card('A').locator('.sub-grip'), card('B'))
  const reordered = await nextCall('reorder_profile', reorders)
  assert.equal(reordered.activeId, 'A')
  assert.equal(reordered.overId, 'B')
  assert.equal(calls('reorder_profile').length, reorders + 1)
  await card('A').getByRole('checkbox').click()
  await card('B').getByRole('checkbox').click()
  await page.getByRole('button', { name: /Удалить выбранные/ }).click()
  await cancel()
  assert.equal(calls('delete_profile').length, deletes)
  await page.getByRole('button', { name: 'Готово', exact: true }).click()
  await confirmCurrent('B')
  await menuAction(local.uid, 'pin')
  const unpin = await nextCall('patch_profile', patches + 1)
  assert.deepEqual([unpin.index, unpin.profile.pinned], [local.uid, false])
  await page.locator('.chip-pin').waitFor({ state: 'detached' })
  assert.equal(await firstListed(), local.uid)
  t.diagnostic(
    'Verified runtime, QR, original file, rules, proxies, groups, per-profile/global Merge and Script; cancelled individual and batch deletion. A card dragged outside batch mode kept the order; the batch handle sent one reorder_profile(A, B).',
  )
  t.diagnostic(
    'A pinned local file came first with its mark; a batch drag from the rest onto it sent nothing; unpinned, it stayed first among the rest without the mark.',
  )

  await page.setViewportSize({ width: 600, height: 720 })
  const fits = await page
    .locator('#page-profiles')
    .evaluate((element) => element.scrollWidth <= element.clientWidth + 1)
  assert.ok(fits, 'narrow subscription layout must fit')
  await action('B', 'more').click()
  const menu = await page.getByRole('menu').boundingBox()
  assert.ok(menu && menu.x >= 0 && menu.x + menu.width <= 601)
  await page.keyboard.press('Escape')
  await page.locator('#add-file').click()
  const compact = await dialog.boundingBox()
  assert.ok(compact && compact.x >= 0 && compact.x + compact.width <= 601)
  await cancel()
  assert.deepEqual(pageErrors, [])
  t.diagnostic(
    'Desktop and compact navigation, menus and editor passed without uncaught page errors.',
  )
})
