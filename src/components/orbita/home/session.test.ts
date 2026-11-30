import { afterEach, beforeEach, expect, test, vi } from 'vitest'

const backend = vi.hoisted(() => ({ since: null as string | null }))
vi.mock('@/services/cmds', () => ({
  getConnectionSince: () => Promise.resolve(backend.since),
}))

const minute = (n: number) => Date.UTC(2026, 10, 19, 10, n)
const at = (n: number) => vi.setSystemTime(minute(n))

async function session() {
  vi.resetModules()
  return import('./session')
}

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

test('a window opened late counts from when the connection came up', async () => {
  const s = await session()
  backend.since = new Date(minute(0)).toISOString()
  at(37)
  s.observeConnection(true)
  expect(s.connectedSince(), 'no time until the backend answers').toBe(null)
  await s.learnConnectionStart()
  expect(s.connectedSince()).toBe(minute(0))
})

test('a drop the window saw starts a new session; a newer core start wins', async () => {
  const s = await session()
  backend.since = new Date(minute(0)).toISOString()
  at(5)
  await s.learnConnectionStart()
  s.observeConnection(true)
  at(20)
  s.observeConnection(false)
  expect(s.connectedSince()).toBe(null)
  at(21)
  s.observeConnection(true)
  expect(s.connectedSince()).toBe(minute(21))
  backend.since = new Date(minute(40)).toISOString()
  at(40)
  await s.learnConnectionStart()
  expect(s.connectedSince()).toBe(minute(40))
})

test('without a start from the backend it counts from when this window saw it', async () => {
  const s = await session()
  backend.since = null
  await s.learnConnectionStart()
  at(3)
  s.observeConnection(true)
  expect(s.connectedSince()).toBe(minute(3))
  s.forgetConnectionStart()
  s.observeConnection(false)
  expect(s.connectedSince()).toBe(null)
})
