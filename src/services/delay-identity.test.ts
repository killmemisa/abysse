import { afterEach, beforeEach, expect, test, vi } from 'vitest'

const { invoke, ping, delayProxyByName } = vi.hoisted(() => ({
  invoke: vi.fn(),
  ping: vi.fn(),
  delayProxyByName: vi.fn(),
}))
vi.mock('@tauri-apps/api/core', () => ({ invoke }))
vi.mock('tauri-plugin-mihomo-api', () => ({
  delayProxyByName,
  healthcheckNodeInProvider: vi.fn(),
}))
vi.mock('./frontend-diagnostics', () => ({ reportFrontendError: vi.fn() }))

import type { InteractableProxyMember } from '@/types/proxy-view'

// Record ids are positions inside one view, so unrelated servers share them.
const server = (
  name = 'Frankfurt',
  provider?: string,
  type = 'Vless',
): InteractableProxyMember => ({
  kind: 'node',
  ref: { kind: 'node', name, recordId: 'c:0' },
  node: {
    recordId: 'c:0',
    name,
    type,
    history: [],
    udp: true,
    xudp: false,
    tfo: false,
    mptcp: false,
    smux: false,
    source: provider
      ? { kind: 'provider', providerName: provider, proxyName: name }
      : { kind: 'core', proxyName: name },
  },
})

let profile = ''

const load = async () => {
  const { getProxyView } = await import('./cmds')
  const { default: delayManager } = await import('./delay')
  return {
    delayManager,
    activate: async (uid: string) => {
      profile = uid
      await getProxyView()
    },
  }
}

beforeEach(() => {
  vi.resetModules()
  ping.mockReset()
  delayProxyByName.mockReset()
  invoke.mockReset()
  invoke.mockImplementation(async (command: string) => {
    if (command === 'get_profiles') return { current: profile, items: [] }
    if (command === 'get_proxy_view') return { schemaVersion: 1 }
    if (command === 'abysse_ping') return ping()
    throw new Error(`Unexpected command: ${command}`)
  })
})
afterEach(() => vi.useRealTimers())

test('a result is not shown for a same-named server of another profile', async () => {
  const { delayManager, activate } = await load()
  ping.mockResolvedValue({ status: 'passed', delay: 42 })
  delayManager.configure({ abysse_ping: true })
  await activate('profile-a')
  await delayManager.checkDelay(server(), 'Proxy', 8000)
  expect(delayManager.getDelayFix(server(), 'Proxy')).toBe(42)

  await activate('profile-b')
  expect(delayManager.getDelayFix(server(), 'Proxy')).toBe(-1)

  await activate('profile-a')
  expect(delayManager.getDelayFix(server(), 'Proxy')).toBe(42)
})

test('after a subscription update only a server whose provider or protocol changed loses its result', async () => {
  const { delayManager, activate } = await load()
  vi.useFakeTimers()
  ping
    .mockResolvedValueOnce({ status: 'passed', delay: 42 })
    .mockResolvedValueOnce({ status: 'passed', delay: 55 })
  delayManager.configure({ abysse_ping: true })
  await activate('profile-a')
  const batch = delayManager.checkListDelay(
    [server(), server('Frankfurt', 'subscription')],
    'Proxy',
    8000,
  )
  await vi.advanceTimersByTimeAsync(1000)
  await batch

  // An update keeps the profile and delivers a new view of its servers.
  await activate('profile-a')
  expect(delayManager.getDelayFix(server(), 'Proxy')).toBe(42)
  expect(
    delayManager.getDelayFix(server('Frankfurt', 'subscription'), 'Proxy'),
  ).toBe(55)
  expect(
    delayManager.getDelayFix(server('Frankfurt', undefined, 'Trojan'), 'Proxy'),
  ).toBe(-1)
})

test('a reply that arrives after a profile switch is dropped while the current request keeps its result', async () => {
  const { delayManager, activate } = await load()
  vi.useFakeTimers()
  let finishPrevious!: (value: { delay: number }) => void
  delayProxyByName
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishPrevious = resolve
        }),
    )
    .mockResolvedValue({ delay: 77 })
  await activate('profile-a')
  const previous = delayManager.checkListDelay(
    [server(), server('Vienna')],
    'Proxy',
    10000,
    1,
  )

  await activate('profile-b')
  const seen: number[] = []
  delayManager.setListener(server(), 'Proxy', ({ delay }) => seen.push(delay))
  const current = delayManager.checkDelay(server(), 'Proxy', 10000)
  await vi.advanceTimersByTimeAsync(500)
  expect((await current).delay).toBe(77)

  finishPrevious({ delay: 42 })
  await vi.advanceTimersByTimeAsync(1000)
  await previous
  expect(delayManager.getDelayFix(server(), 'Proxy')).toBe(77)
  expect(seen).toEqual([-2, 77])
  expect(delayProxyByName).toHaveBeenCalledTimes(2)

  await activate('profile-a')
  expect(delayManager.getDelayFix(server(), 'Proxy')).toBe(-1)
  expect(delayManager.getDelayFix(server('Vienna'), 'Proxy')).toBe(-1)
})

test('a batch stops measuring and recording once its profile is replaced', async () => {
  const { delayManager, activate } = await load()
  vi.useFakeTimers()
  let finishFirst!: (value: { status: 'passed'; delay: number }) => void
  ping
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishFirst = resolve
        }),
    )
    .mockResolvedValue({ status: 'passed', delay: 55 })
  delayManager.configure({ abysse_ping: true })
  await activate('profile-a')
  const batch = delayManager.checkListDelay(
    [server('Frankfurt'), server('Vienna')],
    'Proxy',
    8000,
  )

  await activate('profile-b')
  finishFirst({ status: 'passed', delay: 42 })
  await vi.advanceTimersByTimeAsync(1000)
  await batch
  expect(delayManager.getDelayFix(server('Frankfurt'), 'Proxy')).toBe(-1)
  expect(delayManager.getDelayFix(server('Vienna'), 'Proxy')).toBe(-1)
  expect(ping).toHaveBeenCalledTimes(1)
  expect(delayManager.ping.getSnapshot().running).toBe(false)

  await activate('profile-a')
  expect(delayManager.getDelayFix(server('Frankfurt'), 'Proxy')).toBe(-1)
})
