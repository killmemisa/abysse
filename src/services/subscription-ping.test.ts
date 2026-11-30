import { afterEach, beforeEach, expect, test, vi } from 'vitest'

vi.mock('./delay', () => ({
  default: {
    abysseEnabled: true,
    canStartPing: true,
    setProxyView: vi.fn(),
    checkGroupsDelay: vi.fn(async () => true),
  },
}))
vi.mock('./frontend-diagnostics', () => ({ reportFrontendError: vi.fn() }))

import type { ProxyViewV1 } from '@/types/proxy-view'

import delayManager from './delay'
import { SubscriptionPing } from './subscription-ping'

const readProfiles = vi.fn(async () => ({ current: 'new', items: [] }))
const readView = vi.fn(
  async () => ({ groups: [], global: null }) as unknown as ProxyViewV1,
)
const flush = () => vi.advanceTimersByTimeAsync(0)
beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  delayManager.configure = vi.fn()
  Object.assign(delayManager, { abysseEnabled: true, canStartPing: true })
  readProfiles.mockResolvedValue({ current: 'new', items: [] })
})
afterEach(() => vi.useRealTimers())

test('subscription refresh does not test; a newly imported subscription tests once after activation', async () => {
  const monitor = new SubscriptionPing(readProfiles, readView)
  monitor.activated('new')
  await flush()
  expect(readView).not.toHaveBeenCalled()
  monitor.imported('new')
  await flush()
  expect(readView).not.toHaveBeenCalled()
  monitor.activated('new')
  monitor.activated('new')
  await flush()
  expect(delayManager.checkGroupsDelay).toHaveBeenCalledTimes(1)
  monitor.imported('new')
  monitor.activated('new')
  await flush()
  expect(delayManager.checkGroupsDelay).toHaveBeenCalledTimes(1)
  const reopened = new SubscriptionPing(readProfiles, readView)
  reopened.activated('new')
  await flush()
  expect(delayManager.checkGroupsDelay).toHaveBeenCalledTimes(1)
})

test('initial import respects cooldown and does not test another active subscription', async () => {
  const monitor = new SubscriptionPing(readProfiles, readView)
  monitor.imported('new')
  Object.assign(delayManager, { canStartPing: false })
  monitor.activated('new')
  await vi.advanceTimersByTimeAsync(10000)
  expect(readView).not.toHaveBeenCalled()
  Object.assign(delayManager, { canStartPing: true })
  readProfiles.mockResolvedValue({ current: 'other', items: [] })
  await vi.advanceTimersByTimeAsync(1000)
  expect(readView).not.toHaveBeenCalled()
  readProfiles.mockResolvedValue({ current: 'new', items: [] })
  monitor.activated('new')
  await flush()
  expect(delayManager.checkGroupsDelay).toHaveBeenCalledTimes(1)
})

test('imports while disabled and cancelled pending imports never auto-test after enabling', async () => {
  const monitor = new SubscriptionPing(readProfiles, readView)
  Object.assign(delayManager, { abysseEnabled: false })
  monitor.imported('new')
  Object.assign(delayManager, { abysseEnabled: true })
  monitor.activated('new')
  await flush()
  expect(readView).not.toHaveBeenCalled()
  monitor.imported('new')
  monitor.clear()
  monitor.activated('new')
  await flush()
  expect(readView).not.toHaveBeenCalled()
})

test('startup waits for the core, shares the cooldown, and does not repeat after navigation or WebView reload', async () => {
  const claim = vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false)
  const monitor = new SubscriptionPing(readProfiles, readView, claim)
  await monitor.startup(true)
  await monitor.startup(true)
  expect(claim).toHaveBeenCalledTimes(1)
  expect(readView).not.toHaveBeenCalled()
  Object.assign(delayManager, { canStartPing: false })
  monitor.coreReady()
  await vi.advanceTimersByTimeAsync(9999)
  expect(readView).not.toHaveBeenCalled()
  Object.assign(delayManager, { canStartPing: true })
  await vi.advanceTimersByTimeAsync(1)
  expect(delayManager.checkGroupsDelay).toHaveBeenCalledTimes(1)
  monitor.coreReady()
  monitor.activated('new')
  await monitor.startup(true)
  const recovered = new SubscriptionPing(readProfiles, readView, claim)
  recovered.coreReady()
  await recovered.startup(true)
  await flush()
  expect(delayManager.checkGroupsDelay).toHaveBeenCalledTimes(1)
})

test('enabling Abysse Ping later does not invent a startup check', async () => {
  const claim = vi.fn(async () => true)
  const monitor = new SubscriptionPing(readProfiles, readView, claim)
  monitor.coreReady()
  await monitor.startup(false)
  await monitor.startup(true)
  await flush()
  expect(claim).toHaveBeenCalledTimes(1)
  expect(readView).not.toHaveBeenCalled()
})

test('launch without a profile allows one check for the first import', async () => {
  const monitor = new SubscriptionPing(readProfiles, readView, async () => true)
  readProfiles.mockResolvedValueOnce({ current: '', items: [] })
  monitor.coreReady()
  await monitor.startup(true)
  expect(readView).not.toHaveBeenCalled()
  monitor.imported('new')
  monitor.activated('new')
  await flush()
  expect(delayManager.checkGroupsDelay).toHaveBeenCalledTimes(1)
})

test('startup and a concurrent first import do not create two batches', async () => {
  const monitor = new SubscriptionPing(readProfiles, readView, async () => true)
  monitor.imported('new')
  monitor.activated('new')
  monitor.coreReady()
  await monitor.startup(true)
  await flush()
  expect(delayManager.checkGroupsDelay).toHaveBeenCalledTimes(1)
})

test('disabling before the core becomes ready cancels the startup check', async () => {
  const monitor = new SubscriptionPing(readProfiles, readView, async () => true)
  await monitor.startup(true)
  monitor.clear()
  monitor.coreReady()
  await flush()
  expect(readView).not.toHaveBeenCalled()
})

test('import activation before core readiness consumes the pending startup check', async () => {
  const monitor = new SubscriptionPing(readProfiles, readView, async () => true)
  await monitor.startup(true)
  monitor.imported('new')
  monitor.activated('new')
  await flush()
  monitor.coreReady()
  await flush()
  expect(delayManager.checkGroupsDelay).toHaveBeenCalledTimes(1)
})

test('a subscription added during the startup batch is checked after the queue becomes free', async () => {
  let finish!: (value: boolean) => void
  vi.mocked(delayManager.checkGroupsDelay).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  const monitor = new SubscriptionPing(readProfiles, readView, async () => true)
  monitor.coreReady()
  await monitor.startup(true)
  await flush()
  readProfiles.mockResolvedValue({ current: 'second', items: [] })
  monitor.imported('second')
  monitor.activated('second')
  await flush()
  expect(delayManager.checkGroupsDelay).toHaveBeenCalledTimes(1)
  Object.assign(delayManager, { canStartPing: false })
  finish(true)
  await vi.advanceTimersByTimeAsync(9999)
  expect(delayManager.checkGroupsDelay).toHaveBeenCalledTimes(1)
  Object.assign(delayManager, { canStartPing: true })
  await vi.advanceTimersByTimeAsync(1)
  expect(delayManager.checkGroupsDelay).toHaveBeenCalledTimes(2)
})
