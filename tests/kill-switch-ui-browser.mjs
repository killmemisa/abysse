import assert from 'node:assert/strict'
import process from 'node:process'
import { test } from 'node:test'

import { syntheticBackend } from './modules-ui-fixture.mjs'
import { openSyntheticWebview } from './production-webview.mjs'

const ready = {
  sequence: 1,
  selected: false,
  tunRequested: true,
  canEnable: true,
  tun: 'ready',
  service: 'compatible',
  core: 'serviceRunning',
  lastOperation: 'unknown',
  needsRecovery: false,
}

test('the Kill switch setting shows only what the service state supports', {
  timeout: 120000,
}, async (t) => {
  const shell = syntheticBackend()
  const service = { state: { ...ready }, intents: [], fail: null, lost: false }
  const settings = { saved: {}, patches: [] }
  const backend = {
    invoke: async (command, args) => {
      if (command === 'get_verge_config') {
        return { ...(await shell.invoke(command, args)), ...settings.saved }
      }
      if (command === 'patch_verge_config') {
        settings.patches.push(args.payload)
        Object.assign(settings.saved, args.payload)
        return null
      }
      if (command === 'get_kill_switch_state') {
        if (service.lost) throw new Error('bridge lost')
        return { ...service.state, sequence: ++service.state.sequence }
      }
      if (command === 'set_kill_switch_enabled') {
        service.intents.push(args.enabled)
        if (service.fail) {
          const failure = service.fail
          service.fail = null
          throw failure
        }
        Object.assign(service.state, {
          selected: args.enabled,
          lastOperation: args.enabled ? 'applied' : 'released',
          needsRecovery: false,
        })
        return { ...service.state }
      }
      return shell.invoke(command, args)
    },
  }
  const { page, origin, pageErrors } = await openSyntheticWebview(
    t,
    backend,
    process.env.KILL_SWITCH_DIST,
  )
  await page.goto(origin + '/settings?section=network')

  const panel = page.locator('.ks-panel')
  const toggle = panel.getByRole('switch', {
    name: 'Блокировать интернет без VPN',
    exact: true,
  })
  const lan = panel.getByRole('switch', {
    name: 'Разрешить локальную сеть',
    exact: true,
  })
  const field = (name) => panel.locator(`dd[data-field="${name}"]`)
  const conditions = () => panel.locator('.ks-conditions li')
  const release = panel.getByRole('button', { name: 'Снять защиту' })
  // The store re-reads on focus; the periodic read would take five seconds.
  const reread = async (expected) => {
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await page.waitForFunction(
      (text) =>
        document.querySelector('dd[data-field="last-operation"]')
          ?.textContent === text,
      expected,
    )
  }

  // Stable starts with protection off; every condition for turning it on is listed.
  await field('saved').waitFor()
  await page.waitForFunction(
    () =>
      document.querySelector('dd[data-field="saved"]')?.textContent ===
      'Выключена',
  )
  assert.equal(await toggle.isChecked(), false)
  assert.equal(await toggle.isEnabled(), true)
  assert.equal(await field('last-operation').textContent(), 'Нет подтверждения')
  assert.deepEqual(await conditions().allTextContents(), [
    'Служба Abysse поддерживает защиту',
    'Режим TUN включён',
    'TUN автоматически маршрутизирует весь трафик',
    'Ядро запущено через службу',
  ])
  assert.equal(await conditions().locator('..').locator('[data-met="false"]').count(), 0)
  assert.equal(await release.count(), 0)
  assert.equal(await panel.locator('.ks-note').count(), 0)

  // Without protection the local network choice has nothing to apply to.
  assert.equal(await lan.isDisabled(), true)
  assert.equal(await lan.isChecked(), true)
  assert.equal(
    await panel.getByText('Действует, только пока включена защита').count(),
    1,
  )

  // A refused request leaves the choice off and says why.
  service.fail = { code: 'KILL_SWITCH_ENABLE_FAILED', detail: 'служба отклонила запрос' }
  await toggle.click()
  await panel.getByRole('alert').waitFor()
  assert.equal(
    await panel.getByRole('alert').textContent(),
    'Защита не включена: служба отклонила запрос',
  )
  assert.equal(await toggle.isChecked(), false)

  // Turning it on shows the service's acknowledgement and what it does not prove.
  await toggle.click()
  await reread('Блокировка установлена')
  assert.deepEqual(service.intents, [true, true])
  assert.equal(await toggle.isChecked(), true)
  assert.equal(await field('saved').textContent(), 'Включена')
  assert.equal(
    await panel.locator('.ks-note').first().textContent(),
    'Это последнее, что подтвердила служба. Проходят ли пакеты, Abysse не измеряет.',
  )
  assert.equal(await panel.getByRole('alert').count(), 0)
  assert.equal(await release.isEnabled(), true)

  // With protection on, the local network is open unless the user closes it.
  await page.waitForFunction(
    () => document.querySelector('[aria-labelledby="ks-lan-title"]')?.disabled === false,
  )
  assert.equal(await lan.isChecked(), true)
  await lan.click()
  await page.waitForFunction(() => {
    const input = document.querySelector('[aria-labelledby="ks-lan-title"]')
    return input?.checked === false && input.disabled === false
  })
  assert.deepEqual(settings.patches, [{ abysse_kill_switch_lan: false }])
  if (process.env.KILL_SWITCH_SCREENSHOT) {
    await panel.scrollIntoViewIfNeeded()
    await page.screenshot({ path: process.env.KILL_SWITCH_SCREENSHOT })
  }

  // The service stops answering: the earlier acknowledgement is no longer claimed.
  Object.assign(service.state, {
    service: 'unavailable',
    core: 'unknown',
    lastOperation: 'unknown',
    canEnable: false,
    needsRecovery: true,
  })
  await reread('Неизвестно: нет ответа')
  assert.equal(await conditions().first().textContent(), 'Служба Abysse не отвечает')
  assert.equal(await conditions().first().getAttribute('data-met'), 'false')
  assert.equal(await panel.locator('.ks-note').filter({ hasText: 'последнее, что подтвердила' }).count(), 0)
  assert.equal(await toggle.isEnabled(), true)
  assert.equal(await release.isEnabled(), true)

  // The core is stopped and the block is still applied: release works without a core.
  Object.assign(service.state, {
    service: 'compatible',
    core: 'serviceStopped',
    lastOperation: 'applied',
    needsRecovery: false,
  })
  await reread('Блокировка установлена')
  assert.equal(await conditions().last().textContent(), 'Ядро остановлено')
  await release.click()
  await reread('Блокировка снята')
  assert.deepEqual(service.intents, [true, true, false])
  assert.equal(await toggle.isChecked(), false)
  assert.equal(await release.count(), 0)

  // Without TUN the switch cannot be turned on and the panel says what is missing.
  Object.assign(service.state, {
    core: 'serviceRunning',
    tunRequested: false,
    tun: 'disabled',
    canEnable: false,
    lastOperation: 'unknown',
  })
  await reread('Нет подтверждения')
  assert.equal(await toggle.isDisabled(), true)
  assert.deepEqual(await conditions().allTextContents(), [
    'Служба Abysse поддерживает защиту',
    'Включите режим TUN',
    'Ядро запущено через службу',
  ])

  // The application cannot read the state at all: nothing is shown as known.
  service.lost = true
  await reread('Неизвестно: нет ответа')
  assert.equal(await conditions().count(), 0)
  assert.equal(
    await panel.getByRole('status').textContent(),
    'Abysse сейчас не может прочитать состояние защиты, поэтому оно неизвестно.',
  )
  assert.equal(await toggle.isDisabled(), true)
  assert.equal(await release.isEnabled(), true)
  assert.deepEqual(pageErrors, [])
})
