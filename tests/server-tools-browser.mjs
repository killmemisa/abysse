import assert from 'node:assert/strict'
import process from 'node:process'
import { test } from 'node:test'

import { load } from 'js-yaml'

import { syntheticBackend } from './modules-ui-fixture.mjs'
import { openSyntheticWebview } from './production-webview.mjs'
import { serverTools } from './server-tools-fixture.mjs'

const capabilities = {
  udp: true,
  xudp: false,
  tfo: false,
  mptcp: false,
  smux: false,
}
const names = [
  '🇱🇻 Latvia | Riga-1',
  '🇩🇪 Germany | Frankfurt-1',
  '🇩🇪 Germany | Berlin-2',
  '🇺🇸 United States',
  'Reserve',
  '🇫🇮 Finland | Mieru',
]

function proxyView(now) {
  const records = {}
  const members = names.map((name, index) => {
    const recordId = `node-${index}`
    records[recordId] = {
      recordId,
      name,
      type: 'Vless',
      history: [],
      // The last server comes from a proxy provider of the subscription.
      source:
        name === 'Reserve'
          ? { kind: 'provider', providerName: 'subscription', proxyName: name }
          : { kind: 'core', proxyName: name },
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

function toolsBackend({
  advanced = true,
  ping = true,
  pingMs,
  deepMs,
  cancelMs,
} = {}) {
  const shell = syntheticBackend()
  const tools = serverTools({
    names,
    profileUid: 'A',
    provided: [names[4]],
    pingMs,
    deepMs,
    cancelMs,
  })
  const verge = {
    language: 'ru',
    theme_mode: 'dark',
    abysse_cosmic_enabled: true,
    abysse_ping: ping,
    abysse_server_advanced: advanced,
  }
  const clipboard = []
  const invoke = async (command, args) => {
    const answered = await tools.invoke(command, args)
    if (answered !== undefined) return answered
    switch (command) {
      case 'plugin:clipboard-manager|write_text':
        clipboard.push(args.text)
        return null
      case 'get_verge_config':
        return { ...verge }
      case 'get_profiles': {
        const profiles = await shell.invoke(command, args)
        return { ...profiles, items: profiles.items.map(tools.profileItem) }
      }
      case 'get_proxy_view':
        return proxyView(names[0])
      case 'plugin:mihomo|get_base_config':
        return { mode: 'rule', 'mixed-port': 7897, tun: { enable: false } }
      default:
        return shell.invoke(command, args)
    }
  }
  return { tools, invoke, clipboard }
}

async function openPicker(t, backend) {
  const { page, origin, pageErrors } = await openSyntheticWebview(
    t,
    backend,
    process.env.ORBITA_DIST,
  )
  await page.goto(origin + '/')
  await page.locator('.server-card').click()
  const picker = page.getByRole('dialog')
  await picker.getByRole('option').first().waitFor()
  return { page, picker, pageErrors }
}

const row = (picker, text) =>
  picker.locator('.srow-line').filter({ hasText: text })

test('The ping and the deep check stop at a press, and one server can be checked alone', {
  timeout: 120000,
}, async (t) => {
  const backend = toolsBackend({ pingMs: 900, deepMs: 4000, cancelMs: 900 })
  const { calls } = backend.tools.state
  const count = (command) =>
    calls.filter((call) => call.command === command).length
  const { page, picker, pageErrors } = await openPicker(t, backend)
  const pingButton = picker.locator('#ping-btn')

  // A running Abysse Ping shows its progress and stops at a press: the server being measured
  // is recorded, no further one starts, and the wait before the next run shows at once.
  await pingButton.click()
  await picker
    .getByRole('button', { name: /^Остановить проверку · 0 \/ 6$/ })
    .waitFor()
  await pingButton.click()
  await picker.getByText(/Повтор через \d+ с/).waitFor()
  assert.equal(await pingButton.isDisabled(), true)
  await page.waitForTimeout(1600)
  assert.equal(count('abysse_ping'), 1)
  assert.equal(await picker.locator('.srow .spinner').count(), 0)
  assert.match(await row(picker, 'Riga-1').innerText(), /\d+\s*мс/)
  assert.match(await row(picker, 'Frankfurt-1').innerText(), /—/)

  // The deep check stops the same way; a stopped check leaves no chip behind.
  const deepButton = picker.locator('#deep-btn')
  await page.waitForFunction(
    () => !document.querySelector('#deep-btn')?.hasAttribute('disabled'),
  )
  await deepButton.click()
  await picker.getByText('проверка…').waitFor()
  assert.match(
    await deepButton.getAttribute('aria-label'),
    /^Остановить глубокую проверку · 0 \/ 6$/,
  )
  await deepButton.click()
  await picker.getByText('проверка…').waitFor({ state: 'hidden' })
  assert.equal(count('cancel_region_check'), 1)
  // Until the backend has called the download off, a new deep check cannot start.
  assert.equal(await deepButton.isDisabled(), true)
  await page.waitForFunction(
    () => !document.querySelector('#deep-btn')?.disabled,
    null,
    { timeout: 3000 },
  )
  await page.waitForTimeout(600)
  assert.equal(count('run_node_deep_check'), 1)
  assert.equal(await picker.locator('.srow .chip-ok').count(), 0)

  // One server from its menu: only that server, and the next check waits a second, not ten.
  await page.waitForFunction(
    () => !document.querySelector('#ping-btn')?.hasAttribute('disabled'),
    null,
    { timeout: 12000 },
  )
  await row(picker, 'Berlin-2').click({ button: 'right' })
  const menu = page.getByRole('menu')
  await menu.getByRole('menuitem', { name: 'Проверить пинг' }).click()
  await page.waitForFunction(
    () =>
      /\d+\s*мс/.test(
        [...document.querySelectorAll('.srow-line')].find((line) =>
          line.textContent.includes('Berlin-2'),
        )?.textContent ?? '',
      ),
  )
  assert.deepEqual(
    calls.filter((call) => call.command === 'abysse_ping').map((call) => call.name),
    [names[0], names[2]],
  )
  await page.waitForFunction(
    () => document.querySelector('#ping-btn')?.textContent === 'Abysse Ping',
    null,
    { timeout: 2500 },
  )
  assert.deepEqual(pageErrors, [])
})

test('A row menu opens by pointer and keys, keeps the focus on its row and knows its server', {
  timeout: 120000,
}, async (t) => {
  const backend = toolsBackend()
  const { page, picker, pageErrors } = await openPicker(t, backend)
  const menu = page.getByRole('menu')

  // No control sits inside an option: the actions button is the option's neighbour.
  assert.equal(await picker.locator('[role="option"] button').count(), 0)
  const more = row(picker, 'Frankfurt-1').locator('.srow-more')
  assert.equal(
    await more.getAttribute('aria-label'),
    'Действия с сервером «Германия · Frankfurt-1»',
  )
  await row(picker, 'Frankfurt-1').hover()
  await more.click()
  await menu.waitFor()
  assert.deepEqual(await menu.getByRole('menuitem').allInnerTexts(), [
    'Проверить пинг',
    'Глубокая проверка',
    'Настройки сервера…',
  ])
  await page.keyboard.press('Escape')
  await menu.waitFor({ state: 'hidden' })
  assert.equal(
    await page.evaluate(() => document.activeElement?.textContent),
    await row(picker, 'Frankfurt-1').locator('.srow').textContent(),
  )

  // A server of a proxy provider has no settings of its own here, and the menu says why.
  await row(picker, 'Reserve').click({ button: 'right' })
  const provided = menu.getByRole('menuitem', { name: /Настройки сервера…/ })
  assert.equal(await provided.getAttribute('aria-disabled'), 'true')
  assert.match(
    await provided.innerText(),
    /Сервер приходит из провайдера подписки — его настройки менять нельзя/,
  )
  await page.keyboard.press('Escape')
  await menu.waitFor({ state: 'hidden' })

  // Shift+F10 on the row the arrows reached from the search field: the marked row moves on
  // from the one whose menu was open.
  await picker.locator('#picker-search').focus()
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('Shift+F10')
  await menu.waitFor()
  assert.match(await menu.innerText(), /^Германия · Berlin-2\n/)
  // The arrows move in the menu, not in the list behind it; Escape closes only the menu.
  await page.keyboard.press('ArrowDown')
  assert.equal(
    await page.evaluate(() => document.activeElement?.getAttribute('role')),
    'menuitem',
  )
  await page.keyboard.press('Escape')
  await menu.waitFor({ state: 'hidden' })
  assert.equal(await picker.isVisible(), true)
  assert.match(
    await page.evaluate(() => document.activeElement?.textContent ?? ''),
    /Berlin-2/,
  )
  assert.deepEqual(pageErrors, [])
})

test('Server settings keep only the changed keys, whole maps and all, and stay open on a refusal', {
  timeout: 120000,
}, async (t) => {
  const backend = toolsBackend()
  const { state } = backend.tools
  const edits = () =>
    state.calls.filter((call) => call.command === 'set_server_edit')
  const { page, picker, pageErrors } = await openPicker(t, backend)
  const dialog = page.locator('.srv-dialog [role="dialog"]')
  const open = async (text) => {
    await row(picker, text).click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Настройки сервера…' }).click()
    await dialog.getByLabel('Адрес').waitFor()
  }

  // The form starts from the subscription: the fingerprint and ML-KEM that Abysse adds to a
  // Reality server show as what runs now and are not saved as the person's edit.
  await open('Riga-1')
  assert.match(await dialog.innerText(), /сейчас: firefox \(добавил Abysse\)/)
  assert.match(await dialog.innerText(), /включено: добавит Abysse/)
  await dialog.getByLabel('Имя', { exact: true }).fill('Работа')
  await dialog.getByRole('button', { name: 'Сохранить' }).click()
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(edits().at(-1).edit, { label: 'Работа', fields: {} })
  await row(picker, 'Работа').waitFor()

  // A nested map changes one key and keeps the rest; the port is a number.
  await open('Frankfurt-1')
  await dialog.getByLabel('Порт').fill('8443')
  await dialog.getByLabel('Путь').fill('/new')
  assert.match(await dialog.innerText(), /в подписке: 443/)
  await dialog.getByRole('button', { name: 'Сохранить' }).click()
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(edits().at(-1).edit, {
    fields: {
      port: 8443,
      'ws-opts': {
        path: '/new',
        headers: { Host: 'cdn.example.net', 'User-Agent': 'Mozilla/5.0' },
        'max-early-data': 2048,
        'early-data-header-name': 'Sec-WebSocket-Protocol',
      },
    },
  })
  await row(picker, 'Frankfurt-1').getByText('изменён').waitFor()

  // The form refuses what the core would refuse, in its own words.
  await open('Frankfurt-1')
  assert.equal(await dialog.getByLabel('Порт').inputValue(), '8443')
  await dialog.getByLabel('Порт').fill('70000')
  await dialog.getByRole('button', { name: 'Сохранить' }).click()
  await dialog.getByText('Порт — целое число от 1 до 65535.').waitFor()
  const before = edits().length
  assert.equal(edits().length, before)

  // The core refuses the config: nothing is kept and the dialog says so.
  await dialog.getByLabel('Порт').fill('9443')
  state.nextOutcome = {
    status: 'invalid',
    kind: 'yamlMapping',
    message: 'proxy 3: unsupported transport',
  }
  await dialog.getByRole('button', { name: 'Сохранить' }).click()
  await dialog
    .getByText(
      'Ядро не приняло настройки, работают прежние: proxy 3: unsupported transport',
    )
    .waitFor()
  assert.equal(await dialog.isVisible(), true)
  assert.equal(state.edits[names[1]].fields.port, 8443)

  // Back as in the subscription from the dialog's footer.
  await dialog.getByRole('button', { name: 'Вернуть как в подписке' }).click()
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(edits().at(-1).edit, null)
  await row(picker, 'Frankfurt-1').getByText('изменён').waitFor({ state: 'hidden' })

  // And from the row menu for the labelled one.
  await row(picker, 'Работа').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Вернуть как в подписке' }).click()
  await row(picker, 'Riga-1').waitFor()
  assert.equal(state.edits[names[0]], undefined)
  assert.deepEqual(pageErrors, [])
})

test('Encryption swaps TLS and Reality and leaves the UUID and Flow as they were', {
  timeout: 120000,
}, async (t) => {
  const backend = toolsBackend()
  const { state } = backend.tools
  const edits = () =>
    state.calls.filter((call) => call.command === 'set_server_edit')
  const { page, picker, pageErrors } = await openPicker(t, backend)
  const dialog = page.locator('.srv-dialog [role="dialog"]')
  const open = async (text) => {
    await row(picker, text).click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Настройки сервера…' }).click()
    await dialog.getByLabel('Адрес').waitFor()
  }
  const encryption = dialog.getByRole('combobox', { name: /^Шифрование/ })
  const choose = async (name) => {
    await encryption.click()
    await page.getByRole('option', { name, exact: true }).click()
  }
  const uuid = dialog.getByLabel('UUID', { exact: true })

  // The UUID hides behind dots until the eye shows it.
  await open('Riga-1')
  assert.equal(await encryption.innerText(), 'Reality')
  // hidden as a password field, so a screen reader does not read it out
  assert.equal(await uuid.getAttribute('type'), 'password')
  const eye = dialog.getByRole('button', { name: 'Показать: UUID' })
  assert.equal(await eye.getAttribute('aria-pressed'), 'false')
  // WebView2 (Edge) draws a reveal button of its own in a password field: a rule hides it. Edge
  // gives no computed style for that pseudo-element, so the rule itself is checked; Chrome has no
  // such pseudo-element, and there the check stands down.
  const reveal = await uuid.evaluate((node) => {
    if (!CSS.supports('selector(::-ms-reveal)')) return 'unsupported'
    for (const sheet of document.styleSheets) {
      let rules
      try {
        rules = sheet.cssRules
      } catch {
        continue
      }
      for (const rule of rules)
        if (
          rule.selectorText?.endsWith('::-ms-reveal') &&
          node.matches(rule.selectorText.replace('::-ms-reveal', ''))
        )
          return rule.style.display
    }
    return 'missing'
  })
  assert.ok(['none', 'unsupported'].includes(reveal), reveal)
  await eye.click()
  assert.equal(await uuid.getAttribute('type'), 'text')
  assert.equal(await eye.getAttribute('aria-pressed'), 'true')

  // A bad pin typed under TLS, then Encryption's way back: the pin's row hides and neither its
  // problem nor its value stays behind.
  await choose('TLS')
  await dialog.getByLabel('Закреплённый сертификат SHA-256').fill('abc')
  await dialog
    .locator('.cfg-item', { has: page.getByRole('combobox', { name: /^Шифрование/ }) })
    .getByRole('button', { name: 'вернуть' })
    .click()
  assert.equal(await encryption.innerText(), 'Reality')
  assert.equal(await dialog.getByLabel('Закреплённый сертификат SHA-256').count(), 0)
  await dialog.getByRole('button', { name: 'Сохранить' }).click()
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(edits().at(-1).edit, null)
  await open('Riga-1')

  // Reality to TLS: the Reality group goes, TLS stays on, nothing else changes.
  await choose('TLS')
  assert.equal(await dialog.getByText('Публичный ключ').count(), 0)
  await dialog.getByText('в подписке: Reality').waitFor()
  assert.equal(await uuid.inputValue(), '00000000-0000-4000-8000-000000000001')
  assert.equal(
    await dialog.getByRole('combobox', { name: /^Flow/ }).innerText(),
    'xtls-rprx-vision',
  )
  await dialog.getByRole('button', { name: 'Сохранить' }).click()
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(edits().at(-1).edit, { fields: { 'reality-opts': null } })

  // None: TLS off as well.
  await open('Riga-1')
  assert.equal(await encryption.innerText(), 'TLS')
  await choose('Нет')
  assert.equal(await dialog.getByText('SNI', { exact: true }).count(), 0)
  // Vision cannot run without TLS: Flow drops it, says why and no longer offers it.
  const flow = dialog.getByRole('combobox', { name: /^Flow/ })
  assert.equal(await flow.innerText(), 'Нет')
  await dialog.getByText('Vision работает только поверх TLS или Reality.').waitFor()
  await flow.click()
  assert.deepEqual(await page.getByRole('listbox').getByRole('option').allInnerTexts(), ['Нет'])
  await page.keyboard.press('Escape')
  await dialog.getByRole('button', { name: 'Сохранить' }).click()
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(edits().at(-1).edit, {
    fields: { tls: false, flow: null, 'reality-opts': null },
  })

  // Reality on a TLS server: an empty key, refused at once and until it is typed. What the
  // certificate rows held goes back to the subscription's when Reality hides them, and a key
  // typed before TLS was picked again does not come back with Reality.
  await open('Frankfurt-1')
  const pin = dialog.getByLabel('Закреплённый сертификат SHA-256')
  await pin.fill('abc')
  await choose('Reality')
  await dialog.getByText('Без публичного ключа Reality не подключится.').waitFor()
  await dialog.getByRole('button', { name: 'YAML', exact: true }).click()
  await dialog.locator('.srv-editor').waitFor()
  const sent = edits().length
  await dialog.getByRole('button', { name: 'Сохранить' }).click()
  await dialog.locator('.srv-yaml [role="alert"]', { hasText: 'Без публичного ключа Reality не подключится.' }).waitFor()
  assert.equal(edits().length, sent)
  await dialog.getByRole('button', { name: 'Поля', exact: true }).click()
  await dialog.getByLabel('Публичный ключ').fill('stale')
  await choose('TLS')
  assert.equal(await pin.inputValue(), '')
  await choose('Reality')
  assert.equal(await dialog.getByLabel('Публичный ключ').inputValue(), '')
  await dialog.getByText('Без публичного ключа Reality не подключится.').waitFor()
  const before = edits().length
  await dialog.getByRole('button', { name: 'Сохранить' }).click()
  await page.waitForTimeout(200)
  assert.equal(edits().length, before)
  await dialog.getByLabel('Публичный ключ').fill('  cHVibGljLWtleQ  ')
  await dialog.getByLabel('Short ID').fill('ab12')
  await dialog.getByRole('button', { name: 'Сохранить' }).click()
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(edits().at(-1).edit, {
    fields: { 'reality-opts': { 'public-key': 'cHVibGljLWtleQ', 'short-id': 'ab12' } },
  })
  assert.deepEqual(pageErrors, [])
})

test('Share copies the running server as a link and as YAML, and shows the link as a QR code', {
  timeout: 120000,
}, async (t) => {
  const backend = toolsBackend()
  const { state } = backend.tools
  state.edits[names[0]] = { label: 'Работа' }
  const { page, picker, pageErrors } = await openPicker(t, backend)
  const dialog = page.locator('.srv-dialog [role="dialog"]')
  const open = async (text) => {
    await row(picker, text).click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Настройки сервера…' }).click()
    await dialog.getByLabel('Адрес').waitFor()
  }
  const copied = async (count) => {
    await page.getByText('Скопировано').first().waitFor()
    assert.equal(backend.clipboard.length, count)
    return backend.clipboard.at(-1)
  }

  // The link is what runs, under the name shown: Abysse's fingerprint and ML-KEM included.
  await open('Работа')
  await dialog.getByRole('button', { name: 'Копировать ссылку' }).click()
  const link = await copied(1)
  assert.ok(
    link.startsWith('vless://00000000-0000-4000-8000-000000000001@lv.example.net:443?type=tcp&'),
    link,
  )
  const params = Object.fromEntries(new URL(link).searchParams.entries())
  assert.deepEqual(params, {
    type: 'tcp',
    encryption: 'none',
    flow: 'xtls-rprx-vision',
    security: 'reality',
    sni: 'www.example.com',
    fp: 'firefox',
    pbk: 'cHVibGljLWtleS1leGFtcGxl',
    sid: '6ba85179',
    'support-x25519mlkem768': 'true',
  })
  assert.ok(link.endsWith('#' + encodeURIComponent('Работа')))

  // The YAML is the whole server, under the same name.
  await dialog.getByRole('button', { name: 'Копировать YAML' }).click()
  for (let tries = 0; backend.clipboard.length < 2 && tries < 50; tries++)
    await page.waitForTimeout(20)
  assert.equal(backend.clipboard.length, 2)
  const yaml = load(backend.clipboard.at(-1))
  assert.equal(yaml.name, 'Работа')
  assert.equal(yaml.type, 'vless')
  assert.equal(yaml['client-fingerprint'], 'firefox')
  assert.deepEqual(yaml['reality-opts'], {
    'public-key': 'cHVibGljLWtleS1leGFtcGxl',
    'short-id': '6ba85179',
    'support-x25519mlkem768': true,
  })

  // The QR code opens over the window and closes back to it.
  const qrButton = dialog.getByRole('button', { name: 'Показать QR-код' })
  await qrButton.click()
  const qr = page.locator('.abysse-qr-dialog')
  await qr.locator('svg').waitFor()
  assert.equal(await qr.getByRole('heading').innerText(), 'Работа')
  await qr.getByRole('button', { name: 'Закрыть' }).click()
  await qr.waitFor({ state: 'hidden' })
  assert.equal(await dialog.isVisible(), true)
  assert.equal(await qrButton.evaluate((node) => node === document.activeElement), true)
  await dialog.getByRole('button', { name: 'Отмена' }).click()
  await dialog.waitFor({ state: 'hidden' })

  // A type without a share link: the link and the QR code are off, and the row says why.
  await open('Mieru')
  // Off rows keep the focus, so a screen reader reaches their reason.
  const linkRow = dialog.getByRole('button', { name: 'Копировать ссылку' })
  assert.equal(await linkRow.getAttribute('aria-disabled'), 'true')
  assert.equal(
    await dialog.getByRole('button', { name: 'Показать QR-код' }).getAttribute('aria-disabled'),
    'true',
  )
  await dialog.getByText('У mieru нет общепринятой ссылки — поделитесь YAML.').waitFor()
  await linkRow.focus()
  await linkRow.press('Enter')
  assert.equal(backend.clipboard.length, 2)
  assert.equal(
    await dialog.getByRole('button', { name: 'Копировать YAML' }).getAttribute('aria-disabled'),
    null,
  )
  assert.deepEqual(pageErrors, [])
})

test('A refusal for a row the form hides shows as the window\'s error', {
  timeout: 120000,
}, async (t) => {
  const tools = toolsBackend()
  // The backend refuses an SNI with spaces even where the form hides the SNI row.
  const backend = {
    ...tools,
    invoke: async (command, args) => {
      if (command === 'set_server_edit' && args.edit?.fields?.tls === false)
        throw { code: 'SERVER_EDIT_INVALID', detail: 'servername must not contain spaces' }
      return tools.invoke(command, args)
    },
  }
  const { page, picker, pageErrors } = await openPicker(t, backend)
  const dialog = page.locator('.srv-dialog [role="dialog"]')
  await row(picker, 'Frankfurt-1').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Настройки сервера…' }).click()
  await dialog.getByLabel('Адрес').waitFor()
  await dialog.getByRole('combobox', { name: /^Шифрование/ }).click()
  await page.getByRole('option', { name: 'Нет', exact: true }).click()
  assert.equal(await dialog.getByText('SNI', { exact: true }).count(), 0)
  await dialog.getByRole('button', { name: 'Сохранить' }).click()
  await dialog
    .locator('.srv-alert[role="alert"]', { hasText: 'В SNI не должно быть пробелов.' })
    .waitFor()
  assert.equal(await dialog.isVisible(), true)
  assert.deepEqual(pageErrors, [])
})

test('Without the advanced switch a row offers only its latency check', {
  timeout: 120000,
}, async (t) => {
  const backend = toolsBackend({ advanced: false })
  const { page, picker, pageErrors } = await openPicker(t, backend)
  assert.equal(await picker.locator('#deep-btn').count(), 0)
  await row(picker, 'Frankfurt-1').click({ button: 'right' })
  assert.deepEqual(
    await page.getByRole('menu').getByRole('menuitem').allInnerTexts(),
    ['Проверить пинг'],
  )
  assert.deepEqual(pageErrors, [])
})

test('A label alone saves on a server without a port, and the dialog cannot close mid-save', {
  timeout: 120000,
}, async (t) => {
  const backend = toolsBackend()
  const { state } = backend.tools
  const edits = () =>
    state.calls.filter((call) => call.command === 'set_server_edit')
  const { page, picker, pageErrors } = await openPicker(t, backend)
  const dialog = page.locator('.srv-dialog [role="dialog"]')
  await row(picker, 'Mieru').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Настройки сервера…' }).click()
  await dialog.getByLabel('Адрес').waitFor()
  // A port range instead of a port: the field is empty, optional and says why.
  assert.equal(await dialog.getByLabel('Порт').inputValue(), '')
  await dialog.getByText('Подписка задаёт диапазон портов 2090-2099').waitFor()
  await dialog.getByLabel('Имя', { exact: true }).fill('  Финляндия · UDP  ')
  let release
  state.editHold = new Promise((resolve) => {
    release = resolve
  })
  await dialog.getByRole('button', { name: 'Сохранить' }).click()
  await dialog.getByRole('button', { name: 'Сохраняем…' }).waitFor()
  assert.equal(await dialog.getByRole('button', { name: 'Отмена' }).isDisabled(), true)
  assert.equal(await dialog.getByRole('button', { name: 'Закрыть' }).isDisabled(), true)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(300)
  assert.equal(await dialog.isVisible(), true)
  release()
  state.editHold = null
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(edits().at(-1).edit, { label: 'Финляндия · UDP', fields: {} })
  await row(picker, 'Финляндия · UDP').waitFor()
  assert.deepEqual(pageErrors, [])
})

test('A fingerprint picked for one server holds against the subscription-wide one', {
  timeout: 120000,
}, async (t) => {
  const backend = toolsBackend()
  const { state } = backend.tools
  state.fingerprint = 'safari'
  const edits = () =>
    state.calls.filter((call) => call.command === 'set_server_edit')
  const { page, picker, pageErrors } = await openPicker(t, backend)
  const dialog = page.locator('.srv-dialog [role="dialog"]')
  const open = async () => {
    await row(picker, 'Frankfurt-1').click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Настройки сервера…' }).click()
    await dialog.getByLabel('Адрес').waitFor()
  }
  await open()
  const select = dialog.getByRole('combobox', { name: /^Отпечаток/ })
  assert.equal(await select.innerText(), 'Как для подписки (Safari)')
  await select.click()
  await page.getByRole('option', { name: 'chrome', exact: true }).click()
  await dialog.getByRole('button', { name: 'Сохранить' }).click()
  await dialog.waitFor({ state: 'hidden' })
  // chrome equals the subscription's own value, and is kept all the same.
  assert.deepEqual(edits().at(-1).edit, {
    fields: { 'client-fingerprint': 'chrome' },
  })
  await open()
  assert.equal(await select.innerText(), 'chrome')
  await dialog.getByText('по умолчанию: Как для подписки (Safari)').waitFor()
  assert.deepEqual(pageErrors, [])
})

test('Labels show in the Tools search and on module cards of the running subscription only', {
  timeout: 120000,
}, async (t) => {
  const backend = toolsBackend()
  backend.tools.state.edits[names[1]] = { label: 'Рабочий' }
  const { page, origin, pageErrors } = await openSyntheticWebview(
    t,
    backend,
    process.env.ORBITA_DIST,
  )
  await page.goto(origin + '/proxies')
  await page.locator('.node').first().waitFor()
  await page.getByRole('searchbox').fill('рабоч')
  await page.waitForFunction(
    () => document.querySelectorAll('.node').length === 1,
  )
  assert.equal(await page.locator('.node-name').innerText(), 'Рабочий')

  // Module cards: the running subscription's label, never on a provider's node.
  const shell = syntheticBackend()
  const modules = {
    invoke: async (command, args) => {
      if (command === 'get_server_marks')
        return {
          'DE · Berlin 1': { label: 'Рабочий', edited: false },
          'DE · Berlin 2': { label: 'Чужая', edited: false },
        }
      const answer = await shell.invoke(command, args)
      if (command === 'get_routing_modules') {
        const [first, second] = answer.settings.modules
        first.action = { kind: 'target', name: 'DE · Berlin 1', targetKind: 'node', provider: null }
        second.action = { kind: 'target', name: 'DE · Berlin 2', targetKind: 'node', provider: 'Europa' }
      }
      return answer
    },
  }
  const view = await openSyntheticWebview(t, modules, process.env.ORBITA_DIST)
  await view.page.goto(view.origin + '/modules')
  const titles = view.page.locator('.rt-card .rt-dest-copy strong')
  await titles.first().waitFor()
  const shown = await titles.allInnerTexts()
  assert.ok(shown.includes('Рабочий'))
  assert.ok(!shown.includes('Чужая'))
  assert.deepEqual(pageErrors, [])
  assert.deepEqual(view.pageErrors, [])
})
