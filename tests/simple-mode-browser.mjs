import assert from 'node:assert/strict'
import process from 'node:process'
import { test } from 'node:test'

import { openSyntheticWebview } from './production-webview.mjs'
import { profileBackend } from './profiles-ui-fixture.mjs'

// Simple mode only hides: the seven advanced places go when it is on and come back when it is off.
test('Simple mode hides the advanced places and brings them back', {
  timeout: 180000,
}, async (t) => {
  const shell = profileBackend()
  const saved = []
  const verge = {}
  const backend = {
    ...shell,
    invoke: async (command, args) => {
      switch (command) {
        case 'patch_verge_config':
          saved.push(args.payload)
          Object.assign(verge, args.payload)
          return null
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
        case 'get_provider_settings':
          return { allowed: true, offered: {}, managed: {} }
        case 'plugin:mihomo|get_base_config':
          return { mode: 'rule', 'mixed-port': 7897 }
      }
      const data = await shell.invoke(command, args)
      return command === 'get_verge_config' ? { ...data, ...verge } : data
    },
  }
  const { page, origin, pageErrors } = await openSyntheticWebview(
    t,
    backend,
    process.env.ORBITA_DIST,
  )
  const settings = page.locator('.page-settings')
  const tabNames = () =>
    settings.locator('.segmented.tabs').getByRole('tab').allTextContents()
  const openSettings = async (section) => {
    await page.goto(`${origin}/settings?section=${section}`)
    await settings.locator('.sgroup').first().waitFor()
  }
  const toggle = () => settings.getByRole('switch', { name: 'Простой режим' })

  async function places(simple) {
    await openSettings('general')
    assert.equal((await tabNames()).includes('Инструменты'), !simple)
    await openSettings('network')
    await settings.getByText('Как трафик попадает в Abysse').waitFor()
    assert.equal(
      await settings.getByText('Порты и DNS', { exact: true }).count(),
      simple ? 0 : 1,
    )
    assert.equal(await settings.locator('.lp-panel').count(), simple ? 0 : 1)
    await openSettings('look')
    assert.equal(
      await settings.getByText('Окно и трей').count(),
      simple ? 0 : 1,
    )
    // A link to Tools opens General while the tab is hidden.
    await openSettings('tools')
    assert.equal(
      await settings.locator('.settings-body').getAttribute('data-tab'),
      simple ? 'general' : 'tools',
    )
    if (simple)
      await page.waitForFunction(
        () => new URLSearchParams(location.search).get('section') === 'general',
      )

    await page.goto(origin + '/profile')
    const profiles = page.locator('#page-profiles')
    const more = profiles.locator(
      'article[data-profile-uid="A"] [data-action="more"]',
    )
    await more.waitFor()
    assert.equal(
      await profiles.getByText('Расширения для всех подписок').count(),
      simple ? 0 : 1,
    )
    await more.click()
    const menu = page.getByRole('menu')
    const item = (name) =>
      menu.getByRole('menuitem').and(page.locator(`[data-action="${name}"]`))
    await item('rules').waitFor()
    for (const name of ['proxies', 'groups', 'merge', 'script'])
      assert.equal(await item(name).count(), simple ? 0 : 1, name)
    await page.keyboard.press('Escape')
    await menu.waitFor({ state: 'detached' })

    // The service access tab goes, and with it the tabs; its old link lands on the region.
    await page.goto(origin + '/region?tab=services')
    const region = page.locator('.page-region')
    await region.locator('.page-head h2').waitFor()
    assert.equal(
      await region.locator('.segmented.tabs').count(),
      simple ? 0 : 1,
    )
    if (simple) {
      await region.locator('.region-form').waitFor()
      await page.waitForFunction(() => !location.search.includes('services'))
    }
  }

  await openSettings('general')
  assert.equal(
    await settings
      .locator('.settings-body .sgroup')
      .first()
      .locator('.srow-set')
      .first()
      .getByRole('switch', { name: 'Простой режим' })
      .count(),
    1,
  )
  assert.equal(await toggle().isChecked(), false)
  await places(false)

  await openSettings('general')
  await toggle().click()
  await page.waitForFunction(() => window.syntheticResponses.patch_verge_config)
  assert.deepEqual(saved, [{ abysse_simple_mode: true }])
  // At once, without a reload.
  assert.deepEqual(await tabNames(), [
    'Основные',
    'Сеть',
    'Оформление',
    'Ядро',
    'Об Abysse',
  ])
  await places(true)

  await openSettings('general')
  assert.equal(await toggle().isChecked(), true)
  await toggle().click()
  // The page was loaded again since the first save: its count starts anew.
  await page.waitForFunction(() => window.syntheticResponses.patch_verge_config)
  assert.deepEqual(saved.at(-1), { abysse_simple_mode: false })
  assert.equal((await tabNames()).length, 6)
  await places(false)

  assert.deepEqual(pageErrors, [])
})
