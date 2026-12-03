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


test('Network, core and tools settings keep only the working controls', {
  timeout: 180000,
}, async (t) => {
  const shell = syntheticBackend()
  const verge = {
    ...(await shell.invoke('get_verge_config')),
    enable_system_proxy: false,
    abysse_local_port_open: true,
    abysse_local_port_password: 'k7Hq2mXwP9sRtV4nB8cZ3dLf',
    abysse_log_protection: true,
    app_log_max_size: 4096,
    app_log_max_count: 20,
  }
  const runtime = { 'mixed-port': 7897, 'allow-lan': false, 'log-level': 'info' }
  const clashPatches = []
  const saved = []
  let restarts = 0
  const backend = {
    invoke: async (command, args) => {
      switch (command) {
        case 'get_verge_config':
          return { ...verge }
        case 'patch_verge_config':
          saved.push(args.payload)
          Object.assign(verge, args.payload)
          return null
        case 'get_runtime_config':
          return { ...runtime }
        case 'patch_clash_config':
          clashPatches.push(args.payload)
          Object.assign(runtime, args.payload)
          return null
        case 'restart_core':
          restarts += 1
          return null
        case 'local_port_answers':
          return true
        case 'plugin:mihomo|get_base_config':
          return { mode: 'rule', 'mixed-port': 7897 }
        case 'get_provider_settings':
          return { allowed: true, offered: {}, managed: {} }
        case 'get_kill_switch_state':
          return {
            sequence: 1,
            selected: false,
            tunRequested: false,
            canEnable: true,
            tun: 'disabled',
            service: 'compatible',
            core: 'serviceStopped',
            lastOperation: 'unknown',
            needsRecovery: false,
          }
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
  const view = page.locator('.page-settings')
  const portDialog = async () => {
    await view
      .locator('.srow-set', { hasText: 'Настройка порта' })
      .locator('input')
      .click()
    const dialog = page.getByRole('dialog')
    await dialog.getByText('Смешанный прокси-порт').waitFor()
    const shown = {
      socks: await dialog.getByText('Порт SOCKS-прокси').count(),
      http: await dialog.getByText('Порт HTTP(S)-прокси').count(),
    }
    await dialog.getByRole('button', { name: 'Отмена' }).click()
    await dialog.waitFor({ state: 'hidden' })
    return shown
  }

  // The port with a password: devices on the local network may be let in from its panel.
  await page.goto(origin + '/settings?section=network')
  const panel = view.locator('.lp-panel')
  const lan = panel.getByRole('switch', {
    name: 'Пускать устройства из локальной сети',
  })
  await lan.waitFor()
  assert.equal(await lan.isChecked(), false)
  await panel
    .getByText('Телефон или приставка в той же сети смогут подключиться к порту с паролем.')
    .waitFor()
  assert.equal(await view.getByText('Разрешить доступ из локальной сети').count(), 0)
  await lan.click()
  await page.waitForFunction(() =>
    document
      .querySelector('.lp-panel [aria-labelledby="local-port-lan-title"]')
      ?.matches(':checked'),
  )
  assert.deepEqual(clashPatches, [{ 'allow-lan': true }])
  // Only the system proxy opens the SOCKS and HTTP ports.
  assert.deepEqual(await portDialog(), { socks: 0, http: 0 })

  // With the system proxy the port is open without a password and never to the network.
  verge.enable_system_proxy = true
  await page.reload()
  await panel.locator('[data-field="local-port-state"]').waitFor()
  assert.equal(await panel.getByRole('switch').count(), 1)
  assert.deepEqual(await portDialog(), { socks: 1, http: 1 })

  // Core: a restart instead of the core picker, no controller or web interface.
  await page.goto(origin + '/settings?section=core')
  const restartRow = view.locator('.srow-set', { hasText: 'Перезапустить ядро' })
  await restartRow.getByRole('button', { name: 'Перезапустить' }).click()
  await page.getByText('Ядро перезапущено').waitFor()
  assert.equal(restarts, 1)
  for (const gone of ['Ядро Clash', 'Внешний контроллер', 'Веб-интерфейс'])
    assert.equal(await view.getByText(gone, { exact: true }).count(), 0, gone)

  // Tools: the logs folder lives in General; log limits show the cap while protection is on.
  await page.goto(origin + '/settings?section=tools')
  await view.locator('.settings-body[data-tab="tools"] .sgroup').first().waitFor()
  assert.equal(await view.getByText('Открыть папку логов').count(), 0)
  await view.getByRole('button', { name: 'Расширенные настройки' }).click()
  const misc = page.getByRole('dialog')
  await misc
    .getByText('Пока в «Основных» включено «Ограничение логов», журнал не больше 1024 КБ и 8 файлов.')
    .waitFor()
  const limits = misc.locator('input[type="number"]')
  assert.deepEqual(await limits.evaluateAll((inputs) => inputs.map((i) => [i.value, i.disabled])), [
    ['1024', true],
    ['8', true],
  ])
  for (const gone of ['Включить встроенные улучшения', 'Автоматическая очистка логов'])
    assert.equal(await misc.getByText(gone).count(), 0, gone)
  await misc.getByRole('button', { name: 'Сохранить' }).click()
  await misc.waitFor({ state: 'hidden' })
  // The saved limits stay for when protection is off.
  assert.equal('app_log_max_size' in saved.at(-1), false)
  assert.equal('app_log_max_count' in saved.at(-1), false)
  assert.deepEqual(pageErrors, [])
})


test('DNS defaults and the system proxy address follow the backend', {
  timeout: 180000,
}, async (t) => {
  const shell = syntheticBackend()
  // An older settings file with a LAN host: the backend ignores it and announces 127.0.0.1.
  const verge = {
    ...(await shell.invoke('get_verge_config')),
    enable_system_proxy: true,
    proxy_host: '192.168.1.5',
    verge_mixed_port: 7897,
  }
  const backend = {
    invoke: async (command, args) => {
      switch (command) {
        case 'get_verge_config':
          return { ...verge }
        case 'get_sys_proxy':
          return { enable: true, server: '127.0.0.1:7897', bypass: '' }
        case 'get_auto_proxy':
          return { enable: false, url: '' }
        case 'get_runtime_config':
          return { 'mixed-port': 7897 }
        case 'plugin:mihomo|get_base_config':
          return { mode: 'rule', 'mixed-port': 7897 }
        // The person's own file: two fields of theirs, the rest missing.
        case 'get_dns_config_content':
          return 'dns:\n  enable: true\n  listen: ":53"\n  nameserver:\n    - 8.8.8.8\n'
        case 'get_provider_settings':
          return { allowed: true, offered: {}, managed: {} }
        case 'get_kill_switch_state':
          return {
            sequence: 1,
            selected: false,
            tunRequested: false,
            canEnable: true,
            tun: 'disabled',
            service: 'compatible',
            core: 'serviceStopped',
            lastOperation: 'unknown',
            needsRecovery: false,
          }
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
  const view = page.locator('.page-settings')
  await page.goto(origin + '/settings?section=network')
  const systemProxy = view.getByRole('switch', { name: 'Системный прокси' })
  await systemProxy.waitFor()
  await page.waitForFunction(() =>
    document.querySelector('input[aria-label="Системный прокси"]')?.matches(':checked'),
  )

  await view.getByRole('button', { name: 'Переопределение настроек DNS' }).click()
  const dialog = page.getByRole('dialog')
  const row = (label) =>
    dialog.locator('li', { has: page.getByText(label, { exact: true }) })
  const field = (label) => row(label).locator('input, textarea').first()
  await field('DNS-сервер').waitFor()
  await page.waitForFunction(
    () => document.querySelector('[role="dialog"] input[placeholder=":53"]')?.value === ':53',
  )
  // Saved fields stay; missing ones come from the new defaults.
  assert.equal(await field('DNS-сервер').inputValue(), '8.8.8.8')
  assert.equal(await field('Диапазон FakeIP (IPv6)').inputValue(), '2001:2::0/64')
  assert.equal(await field('DNS-сервер прокси').inputValue(), 'system')
  assert.equal(await field('DNS-сервер по умолчанию').inputValue(), 'system')
  assert.equal(
    await row('Приоритизировать правила').locator('input[type="checkbox"]').isChecked(),
    true,
  )

  await dialog.getByRole('button', { name: 'Сбросить настройки' }).click()
  await page.waitForFunction(
    () => document.querySelector('[role="dialog"] input[placeholder=":53"]')?.value === '',
  )
  assert.equal(
    await field('DNS-сервер').inputValue(),
    'https://1.1.1.1/dns-query, https://8.8.8.8/dns-query',
  )
  assert.equal(
    await field('Фильтр FakeIP').inputValue(),
    '*.lan, *.local, *.arpa, time.*.com, ntp.*.com, *.msftncsi.com, www.msftconnecttest.com',
  )
  assert.equal(await field('DNS-сервер прокси').inputValue(), 'system')
  assert.deepEqual(pageErrors, [])
})

test('Advanced server settings stand under Simple mode, read the old deep check switch and hide with it', {
  timeout: 180000,
}, async (t) => {
  const shell = syntheticBackend()
  // Before 1.1.3 only the deep check button was a choice; it stands in until the new one is set.
  const verge = {
    ...(await shell.invoke('get_verge_config')),
    abysse_deep_check: true,
    abysse_simple_mode: false,
  }
  const saved = []
  const backend = {
    invoke: async (command, args) => {
      switch (command) {
        case 'get_verge_config':
          return { ...verge }
        case 'patch_verge_config':
          saved.push(args.payload)
          Object.assign(verge, args.payload)
          return null
        case 'plugin:mihomo|get_base_config':
          return { mode: 'rule', 'mixed-port': 7897 }
        case 'get_provider_settings':
          return { allowed: true, offered: {}, managed: {} }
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
  const view = page.locator('.page-settings')
  await page.goto(origin + '/settings')
  const rows = view.locator('.sgroup').first().locator('.srow-set')
  await rows.first().waitFor()
  assert.deepEqual(
    (await rows.locator('.srow-set-copy strong').allInnerTexts()).slice(0, 2),
    ['Простой режим', 'Расширенные настройки серверов'],
  )
  const toggle = page.getByRole('switch', {
    name: 'Расширенные настройки серверов',
  })
  assert.equal(await toggle.isChecked(), true)
  await toggle.click()
  while (!saved.length) await page.waitForTimeout(50)
  assert.deepEqual(saved, [{ abysse_server_advanced: false }])
  assert.equal(await toggle.isChecked(), false)

  // The old switch in Core → Server check is gone with its texts.
  await page.goto(origin + '/settings?section=core')
  await view.getByText('Проверка серверов').first().waitFor()
  assert.equal(await view.getByText('Кнопка глубокой проверки').count(), 0)

  // Simple mode hides the switch; what it set stays.
  await page.goto(origin + '/settings')
  await page.getByRole('switch', { name: 'Простой режим' }).click()
  await page
    .getByRole('switch', { name: 'Расширенные настройки серверов' })
    .waitFor({ state: 'detached' })
  assert.deepEqual(saved.at(-1), { abysse_simple_mode: true })
  assert.equal(verge.abysse_server_advanced, false)
  assert.deepEqual(pageErrors, [])
})

test('Dreamcore takes over the old light variant, offers no light choice and dims its scene with a slider', {
  timeout: 180000,
}, async (t) => {
  const shell = syntheticBackend()
  // A settings file from before 1.1.3 still names the light variant.
  const verge = {
    ...(await shell.invoke('get_verge_config')),
    abysse_style: 'monochrome-light',
    abysse_simple_mode: false,
  }
  const saved = []
  const backend = {
    invoke: async (command, args) => {
      switch (command) {
        case 'get_verge_config':
          return { ...verge }
        case 'patch_verge_config':
          saved.push(args.payload)
          Object.assign(verge, args.payload)
          return null
        case 'plugin:mihomo|get_base_config':
          return { mode: 'rule', 'mixed-port': 7897 }
        case 'get_provider_settings':
          return { allowed: true, offered: {}, managed: {} }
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
  const view = page.locator('.page-settings')
  await page.goto(origin + '/settings')
  await view.locator('.segmented.tabs').getByRole('tab').nth(2).click()
  const style = view.getByRole('combobox', { name: 'Стиль оформления' })
  await style.getByText('Дримкор', { exact: true }).first().waitFor()
  assert.deepEqual(
    await page.evaluate(() => {
      const { abysseStyle, abysseTheme } = document.documentElement.dataset
      return { abysseStyle, abysseTheme }
    }),
    { abysseStyle: 'monochrome', abysseTheme: 'dark' },
  )
  await style.click()
  assert.deepEqual(
    await page.getByRole('listbox').getByRole('option').allInnerTexts(),
    ['Стандартный', 'Дримкор'],
  )
  await page.keyboard.press('Escape')

  // The slider stands under the style, from 40 to 100 %, and saves where it is let go.
  const slider = view.getByRole('slider', { name: 'Яркость эффектов' })
  assert.deepEqual(
    await slider.evaluate((node) => [node.min, node.max, node.value]),
    ['0.4', '1', '1'],
  )
  const row = view.locator('.srow-set', {
    has: page.getByRole('slider', { name: 'Яркость эффектов' }),
  })
  await row.getByText('100%', { exact: true }).waitFor()
  await slider.focus()
  await page.keyboard.press('Home')
  while (!saved.length) await page.waitForTimeout(50)
  assert.deepEqual(saved.at(-1), { abysse_scene_brightness: 0.4 })
  await row.getByText('40%', { exact: true }).waitFor()
  await page.keyboard.press('ArrowRight')
  while (saved.length < 2) await page.waitForTimeout(50)
  assert.deepEqual(saved.at(-1), { abysse_scene_brightness: 0.45 })

  // The standard style keeps its scene whole: the slider goes.
  await style.click()
  await page.getByRole('listbox').getByRole('option', { name: 'Стандартный' }).click()
  await style.getByText('Стандартный', { exact: true }).first().waitFor()
  assert.deepEqual(saved.at(-1), { abysse_style: 'standard' })
  assert.equal(await view.getByRole('slider', { name: 'Яркость эффектов' }).count(), 0)
  assert.deepEqual(pageErrors, [])
})
