import assert from 'node:assert/strict'
import process from 'node:process'
import { test } from 'node:test'

import { syntheticBackend } from './modules-ui-fixture.mjs'
import { openSyntheticWebview } from './production-webview.mjs'

test('Settings groups the working settings into the six tabs', {
  timeout: 180000,
}, async (t) => {
  const shell = syntheticBackend()
  const core = { mode: 'rule', patches: [] }
  const verge = {
    ...(await shell.invoke('get_verge_config')),
    enable_tun_mode: true,
    abysse_subscription_route: 'vpn_first',
    abysse_main_switch: 'system_proxy',
  }
  // The subscription chose the main button's action; the update route is the person's own,
  // and the kill switch the subscription asks for could not be turned on yet.
  const provider = {
    allowed: true,
    offered: {
      main_switch: 'system_proxy',
      subscription_route: 'direct',
      kill_switch: true,
    },
    managed: { main_switch: 'system_proxy' },
  }
  const providerCalls = []
  const killSwitch = { selected: false, canEnable: false }
  const saved = []
  const opened = []
  const lookups = []
  // Nothing was found before: the address has not been asked yet.
  let kept = null
  const backend = {
    invoke: async (command, args) => {
      switch (command) {
        case 'get_local_network_info':
          lookups.push(args.how)
          if (args.how !== 'saved')
            kept = {
              info: {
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
                source: 'ipwho.is',
              },
              failure: null,
              measuredAt: '2026-11-14T03:00:00+03:00',
            }
          return kept ?? { info: null, failure: null, measuredAt: null }
        case 'plugin:mihomo|get_base_config':
          return { mode: core.mode, 'mixed-port': 7897 }
        case 'patch_clash_mode':
          core.patches.push(args.payload)
          core.mode = args.payload
          return null
        case 'get_verge_config':
          return { ...verge }
        case 'get_provider_settings':
          return structuredClone(provider)
        case 'reset_provider_setting':
          providerCalls.push(['reset', args.key])
          if (args.key === 'kill_switch') {
            killSwitch.selected = true
            provider.managed.kill_switch = true
          } else {
            verge.abysse_subscription_route = 'direct'
            provider.managed.subscription_route = 'direct'
          }
          return structuredClone(provider)
        case 'set_provider_settings_allowed':
          providerCalls.push(['allowed', args.enabled])
          provider.allowed = args.enabled
          return structuredClone(provider)
        case 'patch_verge_config':
          saved.push(args.payload)
          Object.assign(verge, args.payload)
          return null
        case 'get_windows_region_info':
          return {
            uiLanguage: 'ru-RU',
            formatLocale: 'ru-RU',
            country: 'RU',
            timeZone: 'Russian Standard Time',
            utcOffsetMinutes: 180,
          }
        case 'open_windows_settings':
          opened.push(args.page)
          return null
        case 'get_kill_switch_state':
          return {
            sequence: 1,
            selected: killSwitch.selected,
            tunRequested: false,
            canEnable: killSwitch.canEnable,
            tun: 'disabled',
            service: 'compatible',
            core: 'serviceStopped',
            lastOperation: 'unknown',
            needsRecovery: false,
          }
        case 'get_network_icon_status':
          return { state: 'disabled', error: 0, clock: 'disabled' }
        case 'get_taskbar_time_zones':
          return [
            {
              id: 'Romance Standard Time',
              name: '(UTC+01:00) Брюссель, Копенгаген, Мадрид, Париж',
              now: '14:32',
            },
            {
              id: 'Tokyo Standard Time',
              name: '(UTC+09:00) Осака, Саппоро, Токио',
              now: '22:32',
            },
          ]
        default:
          return shell.invoke(command, args)
      }
    },
  }
  const { page, origin, pageErrors } = await openSyntheticWebview(
    t,
    backend,
    process.env.ORBITA_DIST,
  )
  await page.goto(origin + '/settings')
  const view = page.locator('.page-settings')
  const tabs = view.locator('.segmented.tabs').getByRole('tab')
  const selected = () =>
    view.locator('.segmented.tabs [aria-selected="true"]').textContent()
  const section = () =>
    page.evaluate(() => new URLSearchParams(location.search).get('section'))

  await view.locator('.sgroup').first().waitFor()
  assert.equal(await tabs.count(), 6)
  assert.equal(await selected(), 'Основные')
  assert.equal(await view.locator('.settings-body .sgroup').count(), 4)

  // Language and region: until a country is chosen the globe places the user by their own
  // address. Settings only read the kept one; asking again is a button.
  const country = view.getByRole('combobox', { name: 'Страна на глобусе' })
  const detection = view.locator('[data-detection]')
  assert.equal(await country.getAttribute('value'), 'auto')
  await view.locator('[data-detection="never"]').waitFor()
  assert.match(await detection.innerText(), /один раз[\s\S]*точки на глобусе нет/)
  assert.deepEqual(lookups, ['saved'])
  await view.getByRole('button', { name: 'Определить заново' }).click()
  await view.locator('[data-detection="found"]').waitFor()
  assert.match(await detection.innerText(), /Москва, Россия[\s\S]*мимо VPN/)
  assert.equal(lookups[1], 'refresh')
  // Asking on every connection is the user's choice, off by default.
  const everyConnect = view.getByRole('switch', {
    name: 'Определять мой адрес при каждом подключении',
  })
  assert.equal(await everyConnect.isChecked(), false)
  await everyConnect.click()
  await page.waitForFunction(() => window.syntheticResponses.patch_verge_config)
  assert.deepEqual(saved, [{ abysse_network_lookup_on_connect: true }])
  saved.length = 0
  await page.evaluate(() => {
    window.syntheticResponses.patch_verge_config = 0
  })
  // A long list searches; the automatic choice stays listed above the matches.
  await country.click()
  await page.keyboard.type('Казахстан')
  const countries = page.getByRole('listbox', { name: 'Страна на глобусе' })
  await countries.getByRole('option', { name: 'Автоматически — по IP' }).waitFor()
  await countries.getByRole('option', { name: 'Казахстан', exact: true }).click()
  await page.waitForFunction(() => window.syntheticResponses.patch_verge_config)
  assert.deepEqual(saved, [{ abysse_globe_country: 'KZ' }])
  assert.equal(await country.getAttribute('value'), 'KZ')
  await view.locator('[data-detection="manual"]').waitFor()
  assert.equal(
    await view.getByRole('button', { name: 'Определить заново' }).count(),
    0,
  )
  await country.click()
  await countries.getByRole('option', { name: 'Автоматически — по IP' }).click()
  await view.locator('[data-detection="found"]').waitFor()
  assert.deepEqual(saved.at(-1), { abysse_globe_country: 'auto' })
  // Windows values are shown as Windows reports them; its settings open only on a click.
  const facts = view.locator('.region-facts')
  await facts.getByText('Russian Standard Time (UTC+03:00)').waitFor()
  await facts.getByText('Россия', { exact: true }).waitFor()
  await view.getByRole('button', { name: 'Дата и время' }).click()
  await page.waitForFunction(
    () => window.syntheticResponses.open_windows_settings,
  )
  assert.deepEqual(opened, ['dateTime'])

  // Subscriptions update one of three ways, each explained where it is chosen. The switch of
  // earlier versions is left alone: reading the settings moves it to the default.
  const route = view.getByRole('combobox', { name: 'Как обновлять подписки' })
  await route.getByText('Через VPN, иначе напрямую', { exact: true }).waitFor()
  await route.click()
  const routes = page.getByRole('listbox').getByRole('option')
  assert.deepEqual(await routes.allInnerTexts(), [
    'Через VPN, иначе напрямую\nПодписка обновится, даже если серверы перестали работать',
    'Только через VPN\nИнтернет-провайдер не видит, откуда приходит подписка, но без рабочего сервера она не обновится',
    'Только напрямую\nПодписка обновляется без VPN, и интернет-провайдер это видит',
  ])
  await routes.nth(1).click()
  await route.getByText('Только через VPN', { exact: true }).waitFor()
  assert.deepEqual(saved.at(-1), { abysse_subscription_route: 'vpn_only' })
  // The subscription offers another route: one click brings its value back, marked as its.
  const routeRow = view.locator('.srow-set', {
    has: page.getByRole('combobox', { name: 'Как обновлять подписки' }),
  })
  await routeRow.getByRole('button', { name: 'вернуть как в подписке' }).click()
  await route.getByText('Только напрямую', { exact: true }).waitFor()
  await routeRow.getByText('задано подпиской', { exact: true }).waitFor()
  assert.deepEqual(providerCalls, [['reset', 'subscription_route']])

  await tabs.nth(1).click()
  await view.locator('.ks-panel').waitFor()
  assert.equal(await section(), 'network')
  await view
    .locator('.srow-set', { hasText: 'Действие главной кнопки' })
    .getByText('задано подпиской', { exact: true })
    .waitFor()
  // Like its toggle, the subscription's kill switch comes back only once it can be turned on.
  const killSwitchTitle = view.locator('#ks-title')
  const useOffered = killSwitchTitle.getByRole('button', {
    name: 'вернуть как в подписке',
  })
  assert.equal(await useOffered.isDisabled(), true)
  killSwitch.canEnable = true
  await page.evaluate(() =>
    window.__TAURI_INTERNALS__.invoke('plugin:event|emit', {
      event: 'verge://refresh-verge-config',
      payload: null,
    }),
  )
  await page.waitForFunction(
    () =>
      document.querySelector('#ks-title [data-provider-mark="differs"]')
        ?.disabled === false,
  )
  await useOffered.click()
  await killSwitchTitle.getByText('задано подпиской', { exact: true }).waitFor()
  assert.deepEqual(providerCalls.at(-1), ['reset', 'kill_switch'])
  assert.equal(
    await view
      .getByRole('switch', { name: 'Блокировать интернет без VPN' })
      .isChecked(),
    true,
  )

  // The mode control shows what the core reports and asks the core to change it.
  const mode = view.getByRole('tablist', { name: 'Режим работы' })
  await mode.locator('.is-active', { hasText: 'Правила' }).waitFor()
  await mode.getByRole('tab', { name: 'Напрямую' }).click()
  await mode.locator('.is-active', { hasText: 'Напрямую' }).waitFor()
  assert.deepEqual(core.patches, ['direct'])

  // A preset colour saves its hue and lightness; the planet is always the atlas.
  await tabs.nth(2).click()
  await view.getByRole('button', { name: 'Изумруд' }).click()
  await view.locator('.swatch.is-active').waitFor()
  assert.deepEqual(saved.at(-1), {
    abysse_theme_hue: 158,
    abysse_theme_lightness: 62,
  })
  assert.equal(await view.locator('.style-tile').count(), 0)

  // Windows 11 offers the Wi-Fi icon and the clock in another zone under «Language and region»,
  // turned off, and both say what they do before they are turned on.
  await tabs.nth(0).click()
  await view.locator('.settings-body[data-tab="general"]').waitFor()
  const savedBy = async (action) => {
    const patches = await page.evaluate(
      () => window.syntheticResponses.patch_verge_config ?? 0,
    )
    await action()
    await page.waitForFunction(
      (n) => window.syntheticResponses.patch_verge_config === n,
      patches + 1,
    )
    return saved.at(-1)
  }
  const warning = view.getByText(
    'Эксперимент: встраивается в панель задач Windows, антивирус может обратить на это внимание',
  )
  await warning.first().waitFor()
  assert.equal(await warning.count(), 2)
  const wifiIcon = view.getByRole('switch', { name: 'Значок Wi-Fi при VPN' })
  assert.equal(await wifiIcon.isChecked(), false)
  assert.deepEqual(await savedBy(() => wifiIcon.click()), {
    abysse_physical_network_icon: true,
  })
  const clock = view.getByRole('switch', {
    name: 'Часы на панели задач в другом поясе',
  })
  assert.equal(await clock.isChecked(), false)
  const zone = view.getByRole('combobox', { name: 'Часовой пояс' })
  await zone.getByText('Выберите пояс', { exact: true }).waitFor()
  await zone.click()
  const paris = page.getByRole('option', { name: /Париж/ })
  assert.deepEqual(await savedBy(() => paris.click()), {
    abysse_taskbar_clock_zone: 'Romance Standard Time',
  })
  await view.getByText('Сейчас там 14:32', { exact: true }).waitFor()
  assert.deepEqual(await savedBy(() => clock.click()), {
    abysse_taskbar_clock: true,
  })

  for (const [index, name] of [
    [2, 'look'],
    [3, 'core'],
    [5, 'about'],
    [4, 'tools'],
  ]) {
    await tabs.nth(index).click()
    await view.locator(`.settings-body[data-tab="${name}"] .sgroup`).first().waitFor()
  }
  await view.getByRole('button', { name: /Группы прокси/ }).click()
  await page.waitForFunction(() => location.pathname === '/proxies')

  // A link saved before the tabs were regrouped still opens the matching tab.
  await page.goto(origin + '/settings?section=advanced')
  await view.locator('.settings-body[data-tab="tools"]').waitFor()
  assert.equal(await selected(), 'Инструменты')

  await page.setViewportSize({ width: 940, height: 640 })
  await tabs.nth(0).click()
  await view.locator('.settings-body[data-tab="general"]').waitFor()
  // Without the permission no setting is the subscription's.
  const allow = view.getByRole('switch', {
    name: 'Разрешить подписке настраивать Abysse',
  })
  assert.equal(await allow.isChecked(), true)
  await view.locator('[data-provider-mark="managed"]').first().waitFor()
  await allow.click()
  await page.waitForFunction(
    () => !document.querySelector('[data-provider-mark]'),
  )
  assert.equal(await allow.isChecked(), false)
  assert.deepEqual(providerCalls.at(-1), ['allowed', false])
  assert.deepEqual(pageErrors, [])
})
