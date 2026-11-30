import { beforeEach, expect, it, vi } from 'vitest'

import type { KillSwitchState } from '@/services/bindings'

const transport = vi.hoisted(() => ({
  readKillSwitchState: vi.fn<() => Promise<KillSwitchState>>(),
  applyKillSwitchIntent: vi.fn<(enabled: boolean) => Promise<KillSwitchState>>(),
}))
vi.mock('@/services/kill-switch', () => transport)

const applied: KillSwitchState = {
  sequence: 1,
  selected: true,
  tunRequested: true,
  tun: 'ready',
  service: 'compatible',
  core: 'serviceRunning',
  lastOperation: 'applied',
  needsRecovery: false,
  canEnable: true,
}
const released: KillSwitchState = {
  ...applied,
  sequence: 2,
  selected: false,
  lastOperation: 'released',
}

beforeEach(() => {
  vi.resetModules()
  vi.resetAllMocks()
})

it('does not restore an old applied reply after a successful release', async () => {
  let finish!: (value: KillSwitchState) => void
  transport.readKillSwitchState.mockImplementationOnce(() => new Promise(r => { finish = r }))
    .mockResolvedValue(released)
  transport.applyKillSwitchIntent.mockResolvedValue(released)
  const store = await import('./kill-switch')
  const stale = store.refreshKillSwitchState()
  const intent = store.setKillSwitchEnabled(false)
  expect(store.getKillSwitchSnapshot()).toEqual({ phase: 'applying' })
  await intent
  finish(applied)
  await stale
  expect(store.getKillSwitchSnapshot()).toEqual({ phase: 'ready', state: released })
})

it('reconciles after a rejected intent and drops stale confirmation on IPC failure', async () => {
  transport.readKillSwitchState.mockResolvedValueOnce(applied).mockRejectedValue(new Error('bridge lost'))
  transport.applyKillSwitchIntent.mockRejectedValue(new Error('release not confirmed'))
  const store = await import('./kill-switch')
  await store.refreshKillSwitchState()
  await expect(store.setKillSwitchEnabled(false)).rejects.toThrow('release not confirmed')
  expect(store.getKillSwitchSnapshot()).toEqual({ phase: 'unreachable' })
  transport.readKillSwitchState.mockResolvedValue(released)
  await store.refreshKillSwitchState()
  expect(store.getKillSwitchSnapshot()).toEqual({ phase: 'ready', state: released })
})

it('a lifecycle change invalidates an in-flight sample even without another read', async () => {
  let finish!: (value: KillSwitchState) => void
  transport.readKillSwitchState.mockImplementationOnce(() => new Promise(r => { finish = r }))
  const store = await import('./kill-switch')
  const stale = store.refreshKillSwitchState()
  store.invalidateKillSwitchState()
  finish(applied)
  await stale
  expect(store.getKillSwitchSnapshot()).toEqual({ phase: 'reading' })
})

it('presents a confirmed incident once across repeat signals and remounts', async () => {
  const bus = await import('@/services/bus/core-interruption')
  const present = vi.fn()
  const incident = { id: '9007199254740993', source: 'service' } as const
  bus.deliverCoreInterruption(incident)
  bus.deliverCoreInterruption(incident)
  const unsubscribe = bus.onCoreInterruption(present)
  expect(present).toHaveBeenCalledTimes(1)
  bus.deliverCoreInterruption(incident)
  unsubscribe()
  const detach = bus.onCoreInterruption(present)
  bus.deliverCoreInterruption(incident)
  bus.deliverCoreInterruption({ ...incident, id: '9007199254740992' })
  bus.deliverCoreInterruption({ ...incident, id: '9007199254740994' })
  detach()
  expect(present).toHaveBeenCalledTimes(2)
})
