import {
  delayProxyByName,
  healthcheckNodeInProvider,
} from 'tauri-plugin-mihomo-api'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

vi.mock('tauri-plugin-mihomo-api', () => ({
  delayProxyByName: vi.fn(async () => ({ delay: 123 })),
  healthcheckNodeInProvider: vi.fn(async () => ({ delay: 456 })),
}))
vi.mock('./frontend-diagnostics', () => ({ reportFrontendError: vi.fn() }))
vi.mock('./cmds', () => ({
  abyssePing: vi.fn(async (_name, providerName) => ({
    status: 'passed',
    delay: providerName ? 456 : 123,
  })),
}))

import type { InteractableProxyMember, ProxyViewV1 } from '@/types/proxy-view'
import { DELAY_CHECK_FAILED, classifyDelay } from '@/utils/delay'

import { ABYSSE_PING_URL, expectedPingStatus, planPing } from './abysse-ping'
import { abyssePing } from './cmds'
import { DelayManager } from './delay'

const node = (name: string, provider?: string): InteractableProxyMember => ({
  kind: 'node',
  ref: { kind: 'node', name, recordId: name },
  node: {
    name,
    recordId: name,
    type: 'Mieru',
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

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
})
afterEach(() => vi.useRealTimers())

test('serializes all groups and individual buttons, waits one second, retains a global 10s cooldown', async () => {
  const manager = new DelayManager()
  manager.configure({ abysse_ping: true })
  const a = node('a')
  const b = node('b', 'subscription')
  manager.setDelay(a, 'main', 51)
  manager.setDelay(b, 'main', 76)
  manager.setDelay(a, 'duplicate', 51)
  let finish!: (value: { status: 'passed'; delay: number }) => void
  vi.mocked(abyssePing).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  const first = manager.checkGroupsDelay(
    [
      { group: 'main', members: [a, b] },
      { group: 'duplicate', members: [a] },
    ],
    10000,
  )
  expect(abyssePing).toHaveBeenCalledExactlyOnceWith('a', null, ABYSSE_PING_URL, 204)
  expect(manager.ping.getSnapshot()).toMatchObject({ running: true, total: 2 })
  expect(manager.getDelay(a, 'main')).toBe(-2)
  expect(manager.getDelay(a, 'duplicate')).toBe(-2)
  expect(manager.getDelay(b, 'main')).toBe(-1)
  await manager.checkListDelay([node('c')], 'other-screen', 10000)
  await manager.checkDelay(node('d'), 'single', 10000)
  expect(manager.getDelay(a, 'main')).toBe(-2)
  expect(abyssePing).toHaveBeenCalledTimes(1)
  finish({ status: 'passed', delay: 137 })
  await vi.advanceTimersByTimeAsync(999)
  expect(abyssePing).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(1)
  await first
  expect(abyssePing).toHaveBeenLastCalledWith('b', 'subscription', ABYSSE_PING_URL, 204)
  expect(delayProxyByName).not.toHaveBeenCalled()
  expect(healthcheckNodeInProvider).not.toHaveBeenCalled()
  expect(manager.getDelay(a, 'main')).toBe(137)
  expect(manager.getDelay(a, 'duplicate')).toBe(137)
  expect(manager.getDelay(b, 'main')).toBe(456)
  const stop = manager.ping.subscribe(vi.fn())
  stop()
  expect(manager.ping.getSnapshot().cooldownUntil).toBe(Date.now() + 10000)
  await vi.advanceTimersByTimeAsync(9999)
  await manager.checkDelay(node('cooldown'), 'remounted', 10000)
  expect(abyssePing).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(1)
  await manager.checkDelay(node('after-cooldown'), 'remounted', 10000)
  expect(abyssePing).toHaveBeenCalledTimes(3)
})

test('an 8 second core timeout is an error, never a TCP or direct fallback, and the queue continues', async () => {
  const manager = new DelayManager()
  manager.configure({
    abysse_ping: true,
    default_latency_test: 'https://custom.example/204',
  })
  vi.mocked(abyssePing).mockImplementationOnce(
    () =>
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('HTTP test deadline')), 8000),
      ),
  )
  const batch = manager.checkListDelay(
    [node('timeout'), node('success')],
    'main',
    1234,
  )
  await vi.advanceTimersByTimeAsync(8000)
  expect(manager.getDelay(node('timeout'), 'main')).toBe(1e6)
  expect(manager.ping.getSnapshot().running).toBe(true)
  await vi.advanceTimersByTimeAsync(999)
  expect(abyssePing).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(1)
  await batch
  expect(abyssePing).toHaveBeenLastCalledWith('success', null, 'https://custom.example/204', 200)
  expect(manager.getDelay(node('success'), 'main')).toBe(123)
})

test('suppresses automatic checks but restores standard concurrency and timeout when switched off', async () => {
  const manager = new DelayManager()
  manager.configure({ abysse_ping: true })
  await manager.checkListDelay([node('automatic')], 'g', 10000, 36, true)
  expect(delayProxyByName).not.toHaveBeenCalled()
  manager.configure({ abysse_ping: false })
  const batch = manager.checkListDelay([node('a'), node('b')], 'g', 3210, 2)
  await vi.advanceTimersByTimeAsync(201)
  expect(delayProxyByName).toHaveBeenCalledTimes(2)
  expect(delayProxyByName).toHaveBeenCalledWith(
    'a',
    'http://cp.cloudflare.com/generate_204',
    3210,
  )
  await vi.runAllTimersAsync()
  await batch
  expect(manager.ping.getSnapshot().cooldownUntil).toBe(0)
})

test('mode changes block both individual and batch entry points until the core config is applied', async () => {
  const manager = new DelayManager()
  manager.changingPolicy = true
  await manager.checkDelay(node('single'), 'g', 10000)
  await manager.checkListDelay([node('batch')], 'g', 10000)
  expect(delayProxyByName).not.toHaveBeenCalled()
  manager.configure({ abysse_ping: true })
  await manager.checkListDelay([node('transition')], 'g', 10000)
  expect(abyssePing).not.toHaveBeenCalled()
  manager.changingPolicy = false
  await manager.checkListDelay([node('ready')], 'g', 10000)
  expect(abyssePing).toHaveBeenCalledTimes(1)
})

test('a failed status never becomes a green number or falls back to successful core history', async () => {
  const manager = new DelayManager()
  const member = node('wrong-status')
  if (member.kind !== 'node') throw new Error('Expected node')
  member.node.history = [{ time: new Date().toISOString(), delay: 32 }]
  manager.configure({ abysse_ping: true })
  expect(manager.getDelayFix(member, 'g')).toBe(-1)
  const failedResponse = { status: 'failed' as const, delay: 32 }
  vi.mocked(abyssePing).mockResolvedValueOnce(failedResponse)
  await manager.checkDelay(member, 'g', 8000)
  expect(manager.getDelayFix(member, 'g')).toBe(DELAY_CHECK_FAILED)
  expect(classifyDelay(manager.getDelayFix(member, 'g'))).toBe('failed')
  await vi.advanceTimersByTimeAsync(30 * 60 * 1000 + 1)
  expect(manager.getDelayFix(member, 'g')).toBe(DELAY_CHECK_FAILED)
  expect(abyssePing).toHaveBeenCalledTimes(1)
})

test('missing validation is a failed check, and changing expected status invalidates cached success', async () => {
  const manager = new DelayManager()
  const member = node('custom')
  manager.configure({
    abysse_ping: true,
    default_latency_test: 'https://custom.test/',
    abysse_ping_expected_status: 201,
  })
  await manager.checkDelay(member, 'g', 8000)
  expect(abyssePing).toHaveBeenLastCalledWith(
    'custom',
    null,
    'https://custom.test/',
    201,
  )
  expect(manager.getDelayFix(member, 'g')).toBe(123)
  manager.configure({ abysse_ping_expected_status: 200 })
  expect(manager.getDelayFix(member, 'g')).toBe(-1)
  await vi.advanceTimersByTimeAsync(10000)
  vi.mocked(abyssePing).mockResolvedValueOnce({ status: 'unverified' })
  await manager.checkDelay(member, 'g', 8000)
  expect(manager.getDelayFix(member, 'g')).toBe(DELAY_CHECK_FAILED)
  expect(
    expectedPingStatus({
      default_latency_test: ABYSSE_PING_URL,
      abysse_ping_expected_status: 200,
    }),
  ).toBe(204)
})

test('expands groups with cycles, skips builtins, and keeps identically named provider nodes distinct', () => {
  const a = node('same', 'provider-a')
  const b = node('same', 'provider-b')
  const direct = node('DIRECT')
  const group = {
    name: 'Fastest',
    type: 'Selector',
    now: 'same',
    members: [a.ref, { kind: 'group' as const, name: 'Fastest' }],
    history: [],
    alive: true,
    udp: true,
    xudp: false,
    tfo: false,
    mptcp: false,
    smux: false,
  }
  const view = {
    groups: [group],
    records: { same: a.kind === 'node' && a.node },
  } as unknown as ProxyViewV1
  const tasks = planPing(
    [
      {
        group: 'root',
        members: [
          { kind: 'group', ref: { kind: 'group', name: 'Fastest' }, group },
          a,
          b,
          direct,
        ],
      },
    ],
    view,
  )
  expect(tasks).toHaveLength(2)
  expect(
    tasks[0].targets.map(({ member, group }) => [member.ref.name, group]),
  ).toEqual([
    ['same', 'root'],
    ['Fastest', 'root'],
  ])
})

test('queues a server listed after a nested group before that group, which keeps its selected server', () => {
  const mieru = node('mieru')
  const first = node('vless-1')
  const second = node('vless-2')
  const group = {
    name: 'Fastest',
    type: 'URLTest',
    now: 'vless-2',
    members: [first.ref, second.ref],
    history: [],
    alive: true,
    udp: true,
    xudp: false,
    tfo: false,
    mptcp: false,
    smux: false,
  }
  const view = {
    groups: [group],
    records: {
      'vless-1': first.kind === 'node' && first.node,
      'vless-2': second.kind === 'node' && second.node,
    },
  } as unknown as ProxyViewV1
  const tasks = planPing(
    [
      {
        group: 'main',
        members: [
          { kind: 'group', ref: { kind: 'group', name: 'Fastest' }, group },
          mieru,
        ],
      },
    ],
    view,
  )
  expect(tasks.map(({ member }) => member.ref.name)).toEqual([
    'mieru',
    'vless-1',
    'vless-2',
  ])
  expect(
    tasks[2].targets.map(({ member, group }) => [member.ref.name, group]),
  ).toEqual([
    ['vless-2', 'main'],
    ['Fastest', 'main'],
  ])
})

test('a stopped Abysse Ping starts no further server, records the one out and waits from the stop', async () => {
  const manager = new DelayManager()
  manager.configure({ abysse_ping: true })
  const [a, b, c] = [node('a'), node('b'), node('c')]
  let finish!: (value: { status: 'passed'; delay: number }) => void
  vi.mocked(abyssePing).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  const run = manager.checkGroupsDelay([{ group: 'g', members: [a, b, c] }], 8000)
  expect(manager.ping.getSnapshot()).toMatchObject({ running: true, total: 3 })
  manager.stop()
  // The button leaves the run at once; the queue stays closed until the measurement is in.
  expect(manager.ping.getSnapshot()).toMatchObject({
    running: false,
    settling: true,
    cooldownUntil: Date.now() + 10000,
  })
  expect(manager.canStartPing).toBe(false)
  expect(manager.hasActiveChecks).toBe(true)
  finish({ status: 'passed', delay: 64 })
  await vi.advanceTimersByTimeAsync(2000)
  await run
  expect(abyssePing).toHaveBeenCalledTimes(1)
  expect(manager.getDelay(a, 'g')).toBe(64)
  expect(manager.getDelay(b, 'g')).toBe(-1)
  expect(manager.getDelay(c, 'g')).toBe(-1)
  expect(manager.ping.getSnapshot()).toMatchObject({ settling: false })
  expect(manager.hasActiveChecks).toBe(false)
})

test('one server alone waits only the pause between servers before the next check', async () => {
  const manager = new DelayManager()
  manager.configure({ abysse_ping: true })
  await manager.checkDelay(node('one'), 'g', 8000, true)
  expect(manager.ping.getSnapshot().cooldownUntil).toBe(Date.now() + 1000)
  await vi.advanceTimersByTimeAsync(1000)
  await manager.checkDelay(node('two'), 'g', 8000, true)
  expect(abyssePing).toHaveBeenCalledTimes(2)
})

test('a stopped standard check starts no further server and puts back what it never measured', async () => {
  const manager = new DelayManager()
  const members = ['a', 'b', 'c', 'd'].map((name) => node(name))
  manager.setDelay(members[3], 'g', 88)
  const finishes: ((value: { delay: number }) => void)[] = []
  vi.mocked(delayProxyByName).mockImplementation(
    () =>
      new Promise((resolve) => {
        finishes.push(resolve)
      }),
  )
  const run = manager.checkListDelay(members, 'g', 10000, 2)
  await vi.advanceTimersByTimeAsync(250)
  expect(manager.getRun()).toMatchObject({ running: true, total: 4, completed: 0 })
  manager.stop()
  expect(manager.getRun()).toMatchObject({ running: true, stopping: true })
  finishes.forEach((finish) => finish({ delay: 50 }))
  await vi.runAllTimersAsync()
  await run
  expect(delayProxyByName).toHaveBeenCalledTimes(2)
  expect(manager.getDelay(members[0], 'g')).toBe(50)
  expect(manager.getDelay(members[2], 'g')).toBe(-1)
  expect(manager.getDelay(members[3], 'g')).toBe(88)
  expect(manager.getRun()).toMatchObject({ running: false, stopping: false })
  vi.mocked(delayProxyByName).mockImplementation(async () => ({ delay: 123 }))
})

test('while a stopped standard run is still out, no standard check starts anywhere', async () => {
  const manager = new DelayManager()
  const finishes: ((value: { delay: number }) => void)[] = []
  vi.mocked(delayProxyByName).mockImplementation(
    () =>
      new Promise((resolve) => {
        finishes.push(resolve)
      }),
  )
  const a = node('a')
  const runA = manager.checkListDelay([a, node('a2')], 'A', 10000, 1)
  await vi.advanceTimersByTimeAsync(10)
  expect(manager.getTestingGroups().has('A')).toBe(true)
  manager.stop()
  expect(manager.getRun().stopping).toBe(true)
  // Another group, one server and a whole run are all refused until the run is in.
  await manager.checkListDelay([node('b')], 'B', 10000)
  await manager.checkDelay(node('c'), 'C', 10000, true)
  expect(await manager.checkGroupsDelay([{ group: 'D', members: [node('d')] }], 10000)).toBe(false)
  expect(delayProxyByName).toHaveBeenCalledTimes(1)
  expect(manager.getTestingGroups().has('B')).toBe(false)
  finishes[0]({ delay: 40 })
  await vi.runAllTimersAsync()
  await runA
  expect(manager.getRun()).toMatchObject({ running: false, stopping: false })
  expect(manager.getTestingGroups().size).toBe(0)
  // Once it is in, a new run is a run of its own and stops on its own.
  const runB = manager.checkListDelay([node('b'), node('b2')], 'B', 10000, 1)
  await vi.advanceTimersByTimeAsync(10)
  expect(manager.getRun()).toMatchObject({ running: true, stopping: false, total: 2 })
  manager.stop()
  finishes[1]({ delay: 50 })
  await vi.runAllTimersAsync()
  await runB
  expect(delayProxyByName).toHaveBeenCalledTimes(2)
  vi.mocked(delayProxyByName).mockImplementation(async () => ({ delay: 123 }))
})

test('a server a stopped run never reached shows what it showed before, with its own time', async () => {
  const manager = new DelayManager()
  const finishes: ((value: { delay: number }) => void)[] = []
  vi.mocked(delayProxyByName).mockImplementation(
    () =>
      new Promise((resolve) => {
        finishes.push(resolve)
      }),
  )
  const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((name) => node(name))
  const old = manager.setDelay(b, 'g', 77)
  await vi.advanceTimersByTimeAsync(5000)
  // A wait marker left by another check is never put back.
  manager.setDelay(c, 'g', -2)
  const run = manager.checkListDelay([a, b, c, d], 'g', 10000, 1)
  await vi.advanceTimersByTimeAsync(10)
  // A second batch of the same group does not start.
  await manager.checkListDelay([a], 'g', 10000)
  expect(delayProxyByName).toHaveBeenCalledTimes(1)
  // Another check writes d while the run is out: its result wins.
  const fresh = manager.setDelay(d, 'g', 66)
  manager.stop()
  finishes[0]({ delay: 40 })
  await vi.runAllTimersAsync()
  await run
  expect(manager.getDelay(a, 'g')).toBe(40)
  expect(manager.getDelayUpdate(b, 'g')).toEqual(old)
  expect(manager.getDelay(c, 'g')).toBe(-1)
  expect(manager.getDelayUpdate(d, 'g')).toEqual(fresh)
  vi.mocked(delayProxyByName).mockImplementation(async () => ({ delay: 123 }))
})

test('a stopped run of several groups puts back the groups it never reached', async () => {
  const manager = new DelayManager()
  const finishes: ((value: { delay: number }) => void)[] = []
  vi.mocked(delayProxyByName).mockImplementation(
    () =>
      new Promise((resolve) => {
        finishes.push(resolve)
      }),
  )
  const [a, b] = [node('a'), node('b')]
  const kept = manager.setDelay(b, 'second', 91)
  const run = manager.checkGroupsDelay(
    [
      { group: 'first', members: [a] },
      { group: 'second', members: [b] },
    ],
    10000,
  )
  await vi.advanceTimersByTimeAsync(10)
  expect(manager.getDelay(b, 'second')).toBe(-1)
  manager.stop()
  finishes[0]({ delay: 33 })
  await vi.runAllTimersAsync()
  await run
  expect(manager.getDelay(a, 'first')).toBe(33)
  expect(manager.getDelayUpdate(b, 'second')).toEqual(kept)
  vi.mocked(delayProxyByName).mockImplementation(async () => ({ delay: 123 }))
})

test('a stopped Abysse Ping puts back the results of the servers it never reached', async () => {
  const manager = new DelayManager()
  manager.configure({ abysse_ping: true })
  const [a, b] = [node('a'), node('b')]
  const kept = manager.setDelay(b, 'g', 58)
  let finish!: (value: { status: 'passed'; delay: number }) => void
  vi.mocked(abyssePing).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  const run = manager.checkGroupsDelay([{ group: 'g', members: [a, b] }], 8000)
  expect(manager.getTestingGroups().has('g')).toBe(true)
  manager.stop()
  finish({ status: 'passed', delay: 61 })
  await vi.advanceTimersByTimeAsync(2000)
  await run
  expect(manager.getDelay(a, 'g')).toBe(61)
  expect(manager.getDelayUpdate(b, 'g')).toEqual(kept)
  expect(manager.getTestingGroups().size).toBe(0)
})

test('a stop during the stagger of a wide batch leaves no wait marker behind', async () => {
  for (const stopAt of [50, 'mid'] as const) {
    vi.mocked(delayProxyByName).mockClear()
    const manager = new DelayManager()
    const finishes: ((value: { delay: number }) => void)[] = []
    vi.mocked(delayProxyByName).mockImplementation(
      () =>
        new Promise((resolve) => {
          finishes.push(resolve)
        }),
    )
    const members = Array.from({ length: 25 }, (_, index) => node(`n${index}`))
    const kept = members.map((member, index) =>
      manager.setDelay(member, 'wide', 100 + index),
    )
    const run = manager.checkListDelay(members, 'wide', 10000, 36)
    if (stopAt === 'mid') {
      // Ten workers out; answer three so their workers take the next servers and stagger.
      await vi.advanceTimersByTimeAsync(250)
      finishes.slice(0, 3).forEach((finish) => finish({ delay: 40 }))
      await vi.advanceTimersByTimeAsync(1)
    } else await vi.advanceTimersByTimeAsync(stopAt)
    manager.stop()
    for (let round = 0; round < 5; round++) {
      finishes.forEach((finish) => finish({ delay: 40 }))
      await vi.runAllTimersAsync()
    }
    await run
    const measured = new Set(
      vi.mocked(delayProxyByName).mock.calls.map(([name]) => name),
    )
    members.forEach((member, index) => {
      const shown = manager.getDelayUpdate(member, 'wide')
      expect(shown?.delay, `${stopAt} ${member.ref.name}`).not.toBe(-2)
      if (!measured.has(member.ref.name)) expect(shown).toEqual(kept[index])
    })
    expect(measured.size).toBeLessThan(members.length)
  }
  vi.mocked(delayProxyByName).mockImplementation(async () => ({ delay: 123 }))
})
