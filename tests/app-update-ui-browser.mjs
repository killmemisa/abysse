import assert from 'node:assert/strict'
import process from 'node:process'
import { test } from 'node:test'

import { syntheticBackend } from './modules-ui-fixture.mjs'
import { openSyntheticWebview } from './production-webview.mjs'

test('Abysse offers its own update, downloads it and installs it when asked', {
  timeout: 120000,
}, async (t) => {
  const shell = syntheticBackend()
  const verge = { ...(await shell.invoke('get_verge_config')) }
  const mb = 1024 * 1024
  let state = {
    revision: 1,
    configured: true,
    current: '1.0.20',
    phase: 'idle',
    version: null,
    notes: null,
    date: null,
    received: 0,
    total: null,
    checkedAt: null,
    failure: null,
  }
  const next = (patch) => {
    state = { ...state, ...patch, revision: state.revision + 1 }
    return state
  }
  let finishDownload
  const downloaded = new Promise((resolve) => (finishDownload = resolve))
  const calls = []
  const backend = {
    invoke: async (command, args) => {
      switch (command) {
        case 'get_verge_config':
          return verge
        case 'patch_verge_config':
          calls.push(['patch', args.payload])
          Object.assign(verge, args.payload)
          return null
        case 'get_app_update_state':
          return state
        case 'check_app_update':
          calls.push(['check'])
          return next({
            phase: 'available',
            version: '1.0.21',
            notes:
              'Abysse обновляется сам: без установщика, через VPN, а если он не отвечает — напрямую.\nСписок подписок можно закреплять.',
            date: 1795694400,
            checkedAt: Math.floor(Date.now() / 1000),
          })
        case 'download_app_update':
          calls.push(['download'])
          next({ phase: 'downloading', received: 0, total: 48 * mb })
          await downloaded
          return next({ phase: 'ready', received: 48 * mb })
        case 'install_app_update':
          calls.push(['install'])
          return next({ failure: 'coreStop' })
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
  const shots = process.env.ORBITA_SHOTS
  const shot = async (name) => {
    if (!shots) return
    await page.waitForTimeout(600)
    await page.screenshot({ path: `${shots}/${name}.png` })
  }
  const emit = (payload) =>
    page.evaluate(
      (payload) =>
        window.__TAURI_INTERNALS__.invoke('plugin:event|emit', {
          event: 'abysse://app-update-changed',
          payload,
        }),
      payload,
    )
  const card = page.locator('.abysse-update')
  const dialog = page.getByRole('dialog')
  const row = page.locator('.page-settings').getByText('Проверить обновления')
  const status = (text) =>
    page.locator('.page-settings').getByText(text, { exact: true }).waitFor()

  // «Об Abysse»: nothing checked yet, nothing offered.
  await page.goto(origin + '/settings?section=about')
  await status('Ещё не проверялось')
  assert.equal(await card.count(), 0)
  const auto = page.getByRole('switch', {
    name: 'Проверять обновления автоматически',
  })
  assert.equal(await auto.isChecked(), true)
  await shot('update-settings-idle')

  // The person's own check finds 1.0.21: the sidebar offers it over the version.
  await row.click()
  await status('Доступна версия 1.0.21')
  await card.getByText('Обновление 1.0.21').waitFor()
  assert.deepEqual(calls, [['check']])
  await shot('update-available')

  await card.click()
  await dialog.getByText('Доступна версия 1.0.21').waitFor()
  await dialog.getByText(/Abysse обновляется сам/).waitFor()
  await dialog.getByText('Сейчас 1.0.20 · выпущена 26 ноября 2026').waitFor()
  await shot('update-dialog')

  // The download reports its progress as the backend sends it.
  await dialog.getByRole('button', { name: 'Обновить', exact: true }).click()
  await emit(next({ phase: 'downloading', received: 20 * mb, total: 48 * mb }))
  await dialog.getByText('Загружено 20,0 МБ из 48,0 МБ').waitFor()
  await card.getByText('41 %').waitFor()
  assert.equal(
    await dialog.getByRole('button', { name: 'Остановить загрузку' }).count(),
    1,
  )
  await shot('update-downloading')

  finishDownload()
  await dialog.getByText('Версия 1.0.21 готова к установке').waitFor()
  await card.getByText('Обновление готово').waitFor()
  await shot('update-ready')

  // An installation that did not happen says why and keeps the package.
  await dialog
    .getByRole('button', { name: 'Перезапустить и установить' })
    .click()
  await dialog
    .getByRole('alert')
    .getByText(/Ядро не остановилось/)
    .waitFor()
  await card.getByText('Не получилось, подробнее').waitFor()
  assert.deepEqual(calls.slice(1), [['download'], ['install']])
  await shot('update-failure')
  await dialog.getByRole('button', { name: 'Позже' }).click()
  await dialog.waitFor({ state: 'hidden' })

  await auto.click()
  await page.waitForFunction(() => window.syntheticResponses.patch_verge_config)
  assert.deepEqual(calls.at(-1), ['patch', { abysse_update_check: false }])

  // A build without the releases address checks nothing and offers no switch.
  await emit(
    next({ configured: false, phase: 'idle', version: null, failure: null }),
  )
  await status('В этой сборке обновления не настроены')
  assert.equal(await card.count(), 0)
  assert.equal(await auto.count(), 0)
  await shot('update-not-configured')
  assert.deepEqual(pageErrors, [])
})
