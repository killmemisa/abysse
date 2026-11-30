import { delayProxyByName } from 'tauri-plugin-mihomo-api'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

vi.mock('tauri-plugin-mihomo-api', () => ({
  delayProxyByName: vi.fn(async () => ({ delay: 120 })),
  healthcheckNodeInProvider: vi.fn(async () => ({ delay: 120 })),
}))
vi.mock('./frontend-diagnostics', () => ({ reportFrontendError: vi.fn() }))

import type { ResolvedProxyMember } from '@/types/proxy-view'

import delayManager, { DelayManager } from './delay'
import { reportFrontendError } from './frontend-diagnostics'

const node = (name: string) =>
  ({
    kind: 'node',
    ref: { kind: 'node', name, recordId: `r:${name}` },
    node: {
      recordId: `r:${name}`,
      name,
      history: [],
      source: { kind: 'core', proxyName: name },
    },
  }) as unknown as ResolvedProxyMember

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

let settles = 0
let unsubscribe: () => void

beforeEach(() => {
  settles = 0
  unsubscribe = delayManager.addGroupListener('g', () => {
    settles += 1
  })
})

afterEach(() => unsubscribe())

test('Abysse Ping keeps results without time expiry while standard mode keeps its TTL', () => {
  const now = vi.spyOn(Date, 'now')
  const manager = new DelayManager()
  try {
    now.mockReturnValue(1000)
    manager.configure({ abysse_ping: true })
    manager.setDelay(node('retained'), 'g', 42)
    manager.setDelay(node('failed'), 'g', 1e6)
    now.mockReturnValue(1000 + 365 * 24 * 60 * 60 * 1000)
    expect(manager.getDelayUpdate(node('retained'), 'g')?.delay).toBe(42)
    expect(manager.getDelayUpdate(node('failed'), 'g')?.delay).toBe(1e6)
    manager.configure({ abysse_ping: false })
    expect(manager.getDelayUpdate(node('retained'), 'g')).toBeUndefined()
    manager.setDelay(node('standard'), 'g', 43)
    now.mockReturnValue(Date.now() + 31 * 60 * 1000)
    expect(manager.getDelayUpdate(node('standard'), 'g')).toBeUndefined()
  } finally {
    now.mockRestore()
  }
})

describe('group delay completion', () => {
  test('notifies once after a batch settles', async () => {
    const proxies = Array.from({ length: 6 }, (_, index) => node(`n${index}`))

    await delayManager.checkListDelay(proxies as never, 'g', 5000, 2)
    await flush()

    expect(settles).toBe(1)
  })

  test('notifies only listeners for the completed group', async () => {
    let other = 0
    const stop = delayManager.addGroupListener('other', () => {
      other += 1
    })

    await delayManager.checkDelay(node('a') as never, 'g', 5000)
    await flush()

    expect(settles).toBe(1)
    expect(other).toBe(0)
    stop()
  })
})

test('records core errors and releases the timeout after a successful check', async () => {
  vi.useFakeTimers()
  try {
    const start = Date.now()
    const success = delayManager.checkDelay(
      node('timer-check') as never,
      'diagnostic',
      10000,
    )
    await vi.runAllTimersAsync()
    expect((await success).delay).toBe(120)
    expect(vi.getTimerCount()).toBe(0)
    expect(Date.now() - start).toBe(500)

    vi.mocked(delayProxyByName).mockRejectedValueOnce({
      detail: 'Core connection refused',
    })
    const failure = delayManager.checkDelay(
      node('error-check') as never,
      'diagnostic',
      10000,
    )
    await vi.runAllTimersAsync()
    expect((await failure).delay).toBe(1e6)
    expect(reportFrontendError).toHaveBeenCalledWith(
      'latency',
      { detail: 'Core connection refused' },
      expect.stringContaining('timeout=10000ms'),
    )
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})
