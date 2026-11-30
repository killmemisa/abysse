import { expect, it } from 'vitest'

import type { KillSwitchState } from '@/services/bindings'

import { describeKillSwitch } from './kill-switch-view'

const ready: KillSwitchState = {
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
const view = (patch: Partial<KillSwitchState> = {}) =>
  describeKillSwitch({ phase: 'ready', state: { ...ready, ...patch } })

it('is off by default and can be turned on only when every condition holds', () => {
  const off = view()
  expect(off).toMatchObject({
    checked: false,
    canToggle: true,
    saved: 'settings.killSwitch.state.savedOff',
    lastOperation: 'settings.killSwitch.state.unknown',
    note: null,
    evidence: false,
    release: false,
  })
  expect(off.conditions.map((row) => [row.id, row.met])).toEqual([
    ['service', true],
    ['tunRequested', true],
    ['tun', true],
    ['core', true],
  ])

  const noTun = view({ tunRequested: false, tun: 'disabled', canEnable: false })
  expect(noTun.canToggle).toBe(false)
  expect(noTun.conditions.map((row) => [row.id, row.met])).toEqual([
    ['service', true],
    ['tunRequested', false],
    ['core', true],
  ])
  expect(
    view({ tun: 'autoRouteRequired', canEnable: false }).conditions[2],
  ).toEqual({
    id: 'tun',
    met: false,
    label: 'settings.killSwitch.conditions.tun.autoRouteRequired',
  })
  // Every visible condition holds, yet the service does not control this core session.
  expect(view({ canEnable: false }).conditions.at(-1)).toEqual({
    id: 'session',
    met: false,
    label: 'settings.killSwitch.conditions.session',
  })
})

it('claims a block only as the last acknowledgement of a service that still answers', () => {
  const applied = view({ selected: true, lastOperation: 'applied' })
  expect(applied).toMatchObject({
    checked: true,
    canToggle: true,
    lastOperation: 'settings.killSwitch.state.applied',
    evidence: true,
    release: true,
  })
  // The service went silent: its earlier acknowledgement is no longer shown.
  for (const service of ['unavailable', 'statusUnavailable'] as const) {
    const lost = view({
      selected: true,
      service,
      core: 'unknown',
      lastOperation: 'unknown',
      canEnable: false,
      needsRecovery: true,
    })
    expect(lost).toMatchObject({
      checked: true,
      // Turning off and releasing stay available with a stopped core or a silent service.
      canToggle: true,
      release: true,
      lastOperation: 'settings.killSwitch.state.unreachable',
      evidence: false,
    })
    expect(lost.conditions[0]).toMatchObject({ id: 'service', met: false })
  }
})

it('says what is still owed after an unconfirmed operation', () => {
  expect(
    view({ lastOperation: 'applied', needsRecovery: true }),
  ).toMatchObject({
    checked: false,
    note: 'settings.killSwitch.recovery.stillApplied',
    release: true,
  })
  expect(
    view({ selected: true, lastOperation: 'released', needsRecovery: true })
      .note,
  ).toBe('settings.killSwitch.recovery.notConfirmed')
  expect(view({ needsRecovery: true })).toMatchObject({
    note: 'settings.killSwitch.recovery.pending',
    release: true,
  })
})

it('shows nothing as known while a read is unanswered or the bridge is lost', () => {
  for (const phase of ['reading', 'applying'] as const) {
    expect(describeKillSwitch({ phase })).toMatchObject({
      checked: false,
      canToggle: false,
      conditions: [],
      lastOperation: `settings.killSwitch.state.${phase}`,
      evidence: false,
      release: false,
    })
  }
  expect(describeKillSwitch({ phase: 'unreachable' })).toMatchObject({
    canToggle: false,
    lastOperation: 'settings.killSwitch.state.unreachable',
    note: 'settings.killSwitch.unreachable',
    evidence: false,
    release: true,
  })
})
