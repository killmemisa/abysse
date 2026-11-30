import { expect, test, vi } from 'vitest'

const { dispatch, ref } = vi.hoisted(() => ({
  dispatch: vi.fn(),
  ref: { current: undefined as unknown },
}))
vi.mock('react', () => ({
  useCallback: (callback: unknown) => callback,
  useEffect: (effect: () => void) => {
    effect()
  },
  useReducer: (_reducer: unknown, initial: unknown) => [initial, dispatch],
  useRef: () => ref,
}))
vi.mock('ahooks', () => ({ useLockFn: (fn: unknown) => fn }))
vi.mock('@/hooks/use-verge', () => ({ useVerge: () => ({ verge: {} }) }))
vi.mock('@/services/delay', () => ({
  default: {
    setListener: vi.fn(),
    removeListener: vi.fn(),
    getDelayUpdate: vi.fn(),
    getDelayFix: vi.fn(() => -1),
    checkDelay: vi.fn(),
  },
}))

import delayManager, { type DelayUpdate } from '@/services/delay'
import type { ResolvedProxyMember } from '@/types/proxy-view'

import { useProxyDelayState } from './use-proxy-delay-state'

// A list row is keyed by position, so it outlives the server it first showed.
const server = (name: string) =>
  ({
    kind: 'node',
    ref: { kind: 'node', name, recordId: 'p:0:0' },
    node: { name, history: [] },
  }) as unknown as ResolvedProxyMember

test('a reply for the server a row showed before is not applied to the server it shows now', async () => {
  const previous = server('Frankfurt')
  const current = server('Vienna')
  let finish!: (update: DelayUpdate) => void
  vi.mocked(delayManager.checkDelay).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  vi.mocked(delayManager.getDelayUpdate).mockImplementation((member) =>
    member === current ? { delay: 77, updatedAt: 1 } : undefined,
  )

  const pending = useProxyDelayState(previous, 'Proxy').onDelay()
  useProxyDelayState(current, 'Proxy')
  dispatch.mockClear()
  finish({ delay: 42, updatedAt: 2 })
  await pending

  expect(dispatch).toHaveBeenCalledExactlyOnceWith({ delay: 77, updatedAt: 1 })
})
