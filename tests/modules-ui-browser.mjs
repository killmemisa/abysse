import assert from 'node:assert/strict'
import process from 'node:process'
import { test } from 'node:test'

import { syntheticBackend, targets } from './modules-ui-fixture.mjs'
import { openSyntheticWebview } from './production-webview.mjs'

test('routing modules through the production sidebar and the synthetic IPC boundary', {
  timeout: 120000,
}, async (t) => {
  const backend = syntheticBackend()
  const { page, origin, pageErrors } = await openSyntheticWebview(
    t,
    backend,
    process.env.MODULES_DIST,
  )
  await page.goto(origin + '/logs')

  await page.getByRole('link', { name: 'Модули', exact: true }).click()
  assert.equal(new URL(page.url()).pathname, '/modules')
  const cards = page.locator('.rt-grid article[data-service]')
  const byId = (id) => page.locator('article[data-service="' + id + '"]')
  const profile = page.getByRole('combobox', { name: 'Подписка' })
  const save = page.locator('#rt-save')
  const stored = (id) =>
    backend.views.A.settings.modules.find((row) => row.id === id)
  const customRows = () =>
    backend.views.A.settings.modules.filter((row) => row.custom)
  const waitCards = () => byId('youtube').locator('.rt-dest').waitFor()
  const readCount = () =>
    backend.calls.filter(
      (c) => c.command === 'get_routing_modules' && c.profileUid === 'A',
    ).length
  const saveCount = () =>
    backend.calls.filter((c) => c.command === 'save_routing_modules').length
  async function choose(id, label) {
    await byId(id).locator('button.rt-dest').click()
    await page.getByRole('menuitemradio', { name: label }).click()
  }
  async function pick(combobox, name) {
    // The list closes when the page scrolls: the field is brought into view
    // first, as a person scrolls before clicking.
    await combobox.scrollIntoViewIfNeeded()
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    )
    await combobox.click()
    await page.getByRole('option', { name, exact: true }).click()
  }
  async function commit() {
    await save.click()
    await page.getByText('Все изменения сохранены', { exact: true }).waitFor()
    assert.equal(await save.isDisabled(), true)
  }
  async function reopen() {
    await page.reload()
    await waitCards()
  }
  await waitCards()
  await page.locator('[data-orbita-scene]').waitFor()
  assert.equal(await page.locator('.abysse-window-controls button').count(), 3)
  assert.equal(await profile.getAttribute('value'), 'A')
  await profile.click()
  assert.deepEqual(
    await page
      .getByRole('listbox', { name: 'Подписка' })
      .getByRole('option')
      .locator('strong')
      .allTextContents(),
    ['Профиль A', 'Профиль B'],
  )
  await page.keyboard.press('Escape')
  assert.equal(await cards.count(), 17)
  assert.equal(
    await cards.filter({ hasText: 'По правилам подписки' }).count(),
    17,
  )
  assert.equal(await page.getByText(/Netflix|Рабочий портал/).count(), 0)
  assert.equal(await save.isDisabled(), true)
  t.diagnostic(
    'Sidebar → Modules. Clean A has exactly 17 subscription defaults; remote/local profile selector.',
  )

  await byId('youtube').locator('.rt-dest').click()
  assert.equal(
    await page.getByRole('menuitemradio', { name: /Германия · Berlin/ }).count(),
    2,
  )
  await page.getByRole('menuitemradio', { name: /Германия · Berlin 2/ }).click()
  await choose('telegram', /^Блокировать/)
  await page.getByRole('button', { name: 'Свой модуль', exact: true }).click()
  const editor = page.getByRole('dialog')
  const ownName = 'Тестовый портал'
  await editor.getByLabel('Название').fill(ownName)
  await editor
    .getByRole('button', { name: 'Добавить модуль', exact: true })
    .click()
  await editor
    .getByRole('alert')
    .getByText('Нужно хотя бы одно условие')
    .waitFor()
  await pick(
    editor.getByRole('combobox', { name: 'Тип условия' }),
    'DOMAIN',
  )
  await editor
    .getByRole('textbox', { name: 'Условие', exact: true })
    .fill('portal.test')
  await pick(
    editor.getByRole('combobox', { name: 'Куда отправлять трафик' }),
    'США · New York',
  )
  await editor
    .getByRole('button', { name: 'Добавить модуль', exact: true })
    .click()
  const custom = cards.filter({ hasText: ownName })
  const id = await custom.getAttribute('data-service')
  assert.match(id, /^custom-/)
  const ordered = await cards.evaluateAll((nodes) =>
    nodes.map((node) => node.dataset.service),
  )
  // «Порядок»: the changed modules at their usual place among the subscription's
  // rules; the custom one dragged above the first rule is pinned to the top.
  await page.getByRole('tab', { name: 'Порядок', exact: true }).click()
  const flow = page.locator('.rt-flow-list')
  await flow.waitFor()
  assert.deepEqual(
    await flow
      .locator('.rt-flow-card')
      .evaluateAll((nodes) => nodes.map((node) => node.dataset.service)),
    ordered.filter((service) => ['youtube', 'telegram', id].includes(service)),
  )
  const handle = flow
    .locator(`.rt-flow-card[data-service="${id}"]`)
    .getByRole('button', { name: `Переместить ${ownName}` })
  await handle.scrollIntoViewIfNeeded()
  const grip = await handle.boundingBox()
  const firstRule = await flow.locator('.rt-flow-rule').first().boundingBox()
  const x = grip.x + grip.width / 2
  await page.mouse.move(x, grip.y + grip.height / 2)
  await page.mouse.down()
  await page.mouse.move(x, firstRule.y - 4, { steps: 14 })
  await page.mouse.up()
  await page.locator('[data-dnd-placeholder]').waitFor({ state: 'detached' })
  assert.equal(
    await flow.locator('li').first().getAttribute('data-service'),
    id,
  )
  await page.getByRole('tab', { name: 'Карточки', exact: true }).click()
  assert.equal(saveCount(), 0)
  await commit()
  assert.deepEqual(stored('youtube').action, {
    kind: 'target',
    targetKind: 'node',
    name: targets[1].name,
    provider: 'Europa',
  })
  assert.equal(stored('telegram').action.kind, 'block')
  assert.deepEqual(stored(id).action, {
    kind: 'target',
    targetKind: 'group',
    name: targets[2].name,
    provider: null,
  })
  assert.deepEqual(stored(id).custom.domains, ['portal.test'])
  assert.deepEqual(stored(id).pin, { kind: 'top' })
  assert.deepEqual(
    backend.views.A.settings.modules.map((row) => row.id),
    ordered,
  )
  assert.equal(
    backend.calls.find((c) => c.command === 'save_routing_modules').settings
      .revision,
    0,
  )
  await reopen()
  assert.match(await byId('youtube').innerText(), /Германия · Berlin 2/)
  assert.match(await byId('telegram').innerText(), /Блокировать/)
  assert.match(await custom.innerText(), /США · New York/)
  assert.deepEqual(
    await cards.evaluateAll((nodes) =>
      nodes.map((node) => node.dataset.service),
    ),
    ordered,
  )
  if (process.env.MODULES_SCREENSHOT) {
    await page.screenshot({
      path: process.env.MODULES_SCREENSHOT,
      animations: 'disabled',
    })
  }
  t.diagnostic(
    'A saved a provider node, block, a custom group target pinned to the top. Fresh page retained all assignments.',
  )

  await choose('youtube', /^По правилам подписки/)
  await commit()
  assert.equal(stored('youtube').action.kind, 'subscription')
  await custom.getByRole('button', { name: /Редактировать/ }).click()
  await editor.getByLabel('Название').fill('Портал QA')
  await editor.getByRole('button', { name: 'Добавить условие' }).click()
  await editor
    .getByRole('textbox', { name: 'Условие', exact: true })
    .last()
    .fill('intranet.test')
  await editor.getByRole('button', { name: 'Добавить условие' }).click()
  await pick(
    editor.getByRole('combobox', { name: 'Тип условия' }).last(),
    'PROCESS-NAME',
  )
  await editor
    .getByRole('textbox', { name: 'Условие', exact: true })
    .last()
    .fill('chrome.exe')
  await editor.getByText(/под правило попадёт весь его трафик/).waitFor()
  await editor
    .getByRole('button', { name: /Сохранить|Готово|Применить/ })
    .click()
  const renamed = byId(id)
  await renamed.getByRole('checkbox').click()
  await commit()
  assert.deepEqual(stored(id).custom, {
    name: 'Портал QA',
    enabled: false,
    domains: ['portal.test'],
    domainSuffixes: ['intranet.test'],
    processes: ['chrome.exe'],
  })
  await renamed.getByRole('checkbox').click()
  await commit()
  assert.equal(stored(id).custom.enabled, true)
  t.diagnostic(
    'Reset to subscription; custom name, all three condition types and enable/disable persisted.',
  )

  let release
  backend.control.pauseNext = new Promise((resolve) => {
    release = resolve
  })
  const pending = saveCount() + 1
  const responsesBeforeSwitch = await page.evaluate(
    () => window.syntheticResponses.save_routing_modules || 0,
  )
  await choose('github', /^Напрямую/)
  await save.click()
  await pick(profile, 'Профиль B')
  await waitCards()
  assert.equal(saveCount(), pending)
  assert.equal(await cards.count(), 17)
  assert.equal(
    await cards.filter({ hasText: 'По правилам подписки' }).count(),
    17,
  )
  await page.getByText(/Подписка неактивна/).waitFor()
  release()
  await page.waitForFunction(
    (previous) =>
      (window.syntheticResponses.save_routing_modules || 0) > previous,
    responsesBeforeSwitch,
  )
  await page.waitForFunction(
    () =>
      document.querySelector('#rt-sub')?.value === 'B' &&
      document.querySelector('#rt-save')?.disabled,
  )
  assert.equal(await cards.filter({ hasText: 'Портал QA' }).count(), 0)
  assert.equal(backend.views.B.settings.revision, 0)
  await pick(profile, 'Профиль A')
  await byId('github').getByText('Напрямую', { exact: true }).waitFor()
  t.diagnostic(
    'Delayed save on A completed while B was displayed. B retained 17 defaults and revision zero.',
  )

  await choose('youtube', /Германия · Berlin 2/)
  await commit()
  backend.views.A.inventory.targets = [targets[0], targets[2]]
  backend.views.A.statuses.youtube = 'missing'
  await reopen()
  await byId('youtube').getByRole('button', { name: 'Выбрать замену' }).click()
  await page.getByRole('menuitemradio', { name: /Германия · Berlin 1/ }).click()
  await commit()
  assert.equal(stored('youtube').action.name, targets[0].name)
  backend.views.A.statuses.youtube = 'unavailable'
  backend.views.A.inventory.complete = false
  backend.views.A.inventoryError = 'Тест: провайдер временно недоступен'
  backend.views.A.applyError = 'Тест: ядро отклонило конфигурацию'
  backend.views.A.inventory.ruleMode = false
  await reopen()
  await page
    .getByText(/провайдер временно недоступен/)
    .first()
    .waitFor()
  await page
    .getByText(/ядро отклонило конфигурацию/)
    .first()
    .waitFor()
  await byId('youtube')
    .getByText(/пока неизвестна/)
    .waitFor()
  assert.equal(await page.getByText(/требуется режим «Правила»/).count(), 0)
  assert.match(await byId('youtube').innerText(), /Германия · Berlin 1/)
  assert.equal(stored('youtube').action.name, targets[0].name)
  backend.views.A.inventoryError = null
  backend.views.A.applyError = null
  await reopen()
  await page.getByText(/требуется режим «Правила»/).waitFor()
  backend.views.A.inventory.ruleMode = true
  backend.views.A.statuses.youtube = 'ready'
  await reopen()
  t.diagnostic(
    'A missing target can be replaced. Temporary inventory and apply failures preserve the binding.',
  )

  await choose('claude', /^Напрямую/)
  backend.control.failNext = {
    code: 'TEST_REJECT',
    detail: 'Искусственный отказ сохранения',
  }
  await save.click()
  await byId('claude')
    .getByText(/Искусственный отказ сохранения/)
    .waitFor()
  assert.equal(stored('claude').action.kind, 'subscription')
  backend.views.A.settings.modules.find((row) => row.id === 'adobe').action = {
    kind: 'block',
  }
  backend.views.A.settings.revision++
  const readsBeforeConflict = readCount()
  await save.click()
  await page.getByRole('button', { name: 'Сверить мои правки' }).click()
  assert.ok(readCount() > readsBeforeConflict)
  assert.equal(stored('claude').action.kind, 'subscription')
  await commit()
  assert.equal(stored('adobe').action.kind, 'block')
  assert.equal(stored('claude').action.kind, 'direct')
  t.diagnostic(
    'Save failure stays on the edited card; stale revision triggers a reread, explicit reconciliation and a separate save.',
  )

  await renamed.getByRole('button', { name: /Редактировать/ }).click()
  await editor.getByRole('button', { name: /Удалить/ }).click()
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Подтвердить удаление' })
    .click()
  await commit()
  await reopen()
  assert.equal(customRows().length, 0)
  assert.equal(await cards.count(), 17)

  await choose('gemini', /^Напрямую/)
  await page.getByRole('button', { name: 'Свой модуль', exact: true }).click()
  await editor.getByLabel('Название').fill('Форма при обновлении')
  await editor
    .getByRole('textbox', { name: 'Условие', exact: true })
    .fill('form.test')
  backend.views.A.settings.modules.find((row) => row.id === 'discord').action =
    { kind: 'block' }
  backend.views.A.settings.revision++
  const beforeEvent = readCount()
  await page.evaluate(() =>
    window.__TAURI_INTERNALS__.invoke('plugin:event|emit', {
      event: 'profile-changed',
      payload: 'A',
    }),
  )
  await page.getByText('Сверить мои правки', { exact: true }).waitFor()
  assert.ok(readCount() > beforeEvent)
  assert.equal(
    await editor.getByLabel('Название').inputValue(),
    'Форма при обновлении',
  )
  await editor
    .getByRole('button', { name: 'Добавить модуль', exact: true })
    .click()
  await page.getByRole('button', { name: 'Сверить мои правки' }).click()
  assert.equal(await editor.count(), 0)
  assert.equal(customRows().length, 0)
  await commit()
  assert.equal(stored('gemini').action.kind, 'direct')
  assert.equal(stored('discord').action.kind, 'block')
  assert.deepEqual(customRows()[0].custom.domainSuffixes, ['form.test'])
  assert.equal(await editor.count(), 0)
  t.diagnostic(
    'An IPC profile update while editing a new module kept the form and prior draft. Explicit reconciliation saved both edits and the concurrent remote change.',
  )

  const rail = page.locator('.abysse-sidebar')
  for (const [width, expectedRailWidth] of [
    [1440, 206],
    [880, 66],
    [600, 584],
  ]) {
    await page.setViewportSize({ width, height: 660 })
    const box = await rail.boundingBox()
    assert.ok(
      box && Math.abs(box.width - expectedRailWidth) <= 2,
      'unexpected rail size at ' + width + ': ' + JSON.stringify(box),
    )
    if (width === 600)
      assert.ok(box.height <= 62 && Math.abs(box.y + box.height - 652) <= 2)
    const nav = rail.getByRole('link')
    assert.equal(await nav.count(), 7)
    for (const link of await nav.all()) {
      assert.equal(await link.isVisible(), true)
    }
    const fits = await page
      .locator('.rt-grid')
      .evaluateAll((grids) =>
        grids.every((el) => el.scrollWidth <= el.clientWidth + 1),
      )
    assert.ok(fits, 'horizontal card grid overflow at ' + width)
  }
  await page.getByRole('button', { name: 'Свой модуль', exact: true }).click()
  const sheet = await editor.boundingBox()
  assert.ok(sheet && sheet.x >= 0 && sheet.x + sheet.width <= 601)
  await editor.getByRole('button', { name: 'Отмена' }).click()
  await page.getByRole('tab', { name: 'Порядок', exact: true }).click()
  await page.locator('.rt-flow-list').waitFor()
  await page.getByRole('tab', { name: 'Карточки', exact: true }).click()
  await page.setViewportSize({ width: 940, height: 640 })
  await byId('youtube').locator('.rt-dest').click()
  const compactMenu = await page.getByRole('dialog').boundingBox()
  assert.ok(
    compactMenu &&
      compactMenu.x >= 0 &&
      compactMenu.x + compactMenu.width <= 941,
  )
  await page.keyboard.press('Escape')
  // The popover reports its dismissal in a later task.
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  assert.deepEqual(pageErrors, [])
  t.diagnostic(
    'Custom module deletion survived reopening. Sidebar at 1440/880/600, compact forms, ordering and route menu passed without page errors.',
  )
})

test('Russian cards stand on their own shelf: the browser for Russian sites and Yandex telemetry', {
  timeout: 120000,
}, async (t) => {
  const backend = syntheticBackend({ russia: true })
  const { page, origin, pageErrors } = await openSyntheticWebview(
    t,
    backend,
    process.env.MODULES_DIST,
  )
  const shots = process.env.ORBITA_SHOTS
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(origin + '/modules')
  const card = (id) => page.locator('article[data-service="' + id + '"]')
  await card('ru-browser').locator('.rt-dest').waitFor()
  assert.deepEqual(
    await page
      .locator('.rt-group')
      .evaluateAll((nodes) => nodes.map((node) => node.dataset.group)),
    ['russia', 'services'],
  )
  assert.deepEqual(
    await page
      .locator('.rt-group[data-group="russia"] article[data-service]')
      .evaluateAll((nodes) => nodes.map((node) => node.dataset.service)),
    ['russia', 'russia-apps', 'ru-browser', 'yandex-telemetry'],
  )
  const browser = card('ru-browser')
  assert.match(await browser.innerText(), /Браузер для России/)
  // The chosen browser stands in the footer, where other cards name what they match.
  assert.equal(
    await browser.locator('.rt-own-foot .rt-browser-name').innerText(),
    'Яндекс Браузер',
  )
  assert.equal(await browser.locator('[data-browser-default]').count(), 0)
  const telemetry = card('yandex-telemetry')
  assert.match(await telemetry.innerText(), /Блокировать/)
  assert.match(
    await telemetry.innerText(),
    /автозапуск программ Яндекса Abysse не трогает/,
  )
  if (shots) {
    await page.waitForTimeout(800)
    await page.screenshot({
      path: `${shots}/modules-russia.png`,
      animations: 'disabled',
    })
  }

  // A browser installed while the page is open shows up once the window has the focus again,
  // and when the list opens: the backend looks at the disk on every read.
  const reads = () =>
    backend.calls.filter((call) => call.command === 'get_ru_browsers').length
  const installed = (id) =>
    (backend.ruBrowsers.browsers.find((item) => item.id === id).installed =
      true)
  const picker = browser.getByRole('combobox', { name: 'Браузер' })
  const before = reads()
  installed('vivaldi')
  // Past the cache's five-second pause after the focus the page got when it opened.
  await page.waitForTimeout(5200)
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  for (let wait = 0; wait < 60 && reads() <= before; wait++)
    await page.waitForTimeout(50)
  assert.ok(reads() > before, 'the window focus read the browsers again')
  installed('brave')
  const opened = reads()
  await picker.click()
  await page.getByRole('option', { name: /Brave/ }).waitFor()
  await page.getByRole('option', { name: /Vivaldi/ }).waitFor()
  assert.ok(reads() > opened, 'opening the list read the browsers again')
  await page.keyboard.press('Escape')

  // Another browser: it is the default one here, so the card warns; Yandex Browser stays direct.
  await picker.click()
  await page.getByRole('option', { name: /Google Chrome/ }).click()
  await browser.locator('[data-browser-default]').waitFor()
  assert.deepEqual(
    backend.calls
      .filter((call) => call.command === 'set_ru_browser')
      .map((call) => call.id),
    ['chrome'],
  )
  assert.match(await browser.innerText(), /Яндекс Браузер тоже идёт мимо VPN/)
  if (shots) {
    await page.waitForTimeout(400)
    await browser.screenshot({
      path: `${shots}/modules-russia-chrome.png`,
      animations: 'disabled',
    })
  }

  // The rules sheet names both browsers by the path of their programs.
  await browser.locator('.rt-card-act').click()
  const sheet = page.getByRole('dialog')
  await sheet
    .getByText('PROCESS-PATH-WILDCARD', { exact: false })
    .first()
    .waitFor()
  const lines = await sheet.innerText()
  assert.ok(
    lines.includes(
      String.raw`PROCESS-PATH-WILDCARD,*\google\chrome\application\chrome.exe`,
    ),
    lines,
  )
  assert.ok(
    lines.includes(
      String.raw`PROCESS-PATH-WILDCARD,*\yandex\yandexbrowser\application\browser.exe`,
    ),
    lines,
  )
  await page.keyboard.press('Escape')
  await sheet.waitFor({ state: 'hidden' })

  // Telemetry switches between blocking and the subscription's rules.
  await telemetry.getByRole('checkbox').uncheck()
  await page.locator('#rt-save').click()
  await page.waitForFunction(
    () => window.syntheticResponses.save_routing_modules,
  )
  const saved = backend.views.A.settings.modules.find(
    (row) => row.id === 'yandex-telemetry',
  )
  assert.equal(saved.action.kind, 'subscription')
  assert.deepEqual(pageErrors, [])
})
