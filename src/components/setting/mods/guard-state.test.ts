import { createElement } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { GuardState } from './guard-state'

const hooks = vi.hoisted(() => ({
  refs: [] as { current: unknown }[],
  cursor: 0,
}))

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  useRef: (initial: unknown) =>
    (hooks.refs[hooks.cursor++] ??= { current: initial }),
}))

type Save = (value: number, oldValue: number) => Promise<void>

// Renders again with the stored value before every change, the way the owning
// settings dialog does, while the mocked refs persist between those renders.
const mount = (waitTime: number, onGuard: Save) => {
  const field = { value: 100, errors: [] as Error[] }
  const type = (value: number) => {
    hooks.cursor = 0
    GuardState<number>({
      value: field.value,
      waitTime,
      onChange: (next) => {
        field.value = next
      },
      onGuard,
      onCatch: (error) => {
        field.errors.push(error)
      },
      children: createElement('input'),
    }).props.onChange(value)
  }
  return { field, type }
}

beforeEach(() => {
  hooks.refs = []
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

it('saves only the last value typed within the debounce wait', async () => {
  const start = Date.now()
  const saves: { at: number; value: number; oldValue: number }[] = []
  const { field, type } = mount(400, async (value, oldValue) => {
    saves.push({ at: Date.now() - start, value, oldValue })
  })

  const shown: number[] = []
  for (const value of [8, 80, 800]) {
    type(value)
    shown.push(field.value)
    await vi.advanceTimersByTimeAsync(100)
  }
  await vi.advanceTimersByTimeAsync(1000)

  expect({ shown, saves }).toEqual({
    shown: [8, 80, 800],
    saves: [{ at: 600, value: 800, oldValue: 100 }],
  })
})

it('rolls a failed debounced save back to the value shown before the burst', async () => {
  const error = new Error('save failed')
  const { field, type } = mount(400, () => Promise.reject(error))

  type(8)
  await vi.advanceTimersByTimeAsync(100)
  type(80)
  await vi.advanceTimersByTimeAsync(400)

  expect(field.value).toBe(100)
  expect(field.errors).toEqual([error])
})

it('keeps the rollback value for a change handled after the wait but before the timer runs', async () => {
  const save = vi.fn<Save>().mockRejectedValue(new Error('save failed'))
  const { field, type } = mount(400, save)

  type(8)
  // The clock passes the wait while the pending timer has not run yet.
  vi.setSystemTime(Date.now() + 400)
  type(80)
  await vi.advanceTimersByTimeAsync(400)

  expect({ calls: save.mock.calls, shown: field.value }).toEqual({
    calls: [[80, 100]],
    shown: 100,
  })
})

it.each([0, 400])(
  'runs one save at a time and rolls back a failed one with waitTime %i',
  async (waitTime) => {
    const error = new Error('save failed')
    let finish!: () => void
    const save = vi
      .fn<Save>()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve
          }),
      )
      .mockRejectedValueOnce(error)
    const { field, type } = mount(waitTime, save)

    type(8)
    await vi.advanceTimersByTimeAsync(waitTime)
    type(80)
    await vi.advanceTimersByTimeAsync(waitTime)
    expect(field.value).toBe(8)
    expect(save.mock.calls).toEqual([[8, 100]])

    finish()
    await vi.advanceTimersByTimeAsync(0)
    type(80)
    expect(field.value).toBe(80)
    await vi.advanceTimersByTimeAsync(waitTime)
    expect(save.mock.calls).toEqual([
      [8, 100],
      [80, 8],
    ])
    expect(field.value).toBe(8)
    expect(field.errors).toEqual([error])
  },
)
