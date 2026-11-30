import { beforeEach, describe, expect, it, vi } from 'vitest'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke }))
vi.mock('@/services/notice-service', () => ({
  errorDetail: (error: { detail: string }) => error.detail,
}))

describe('GEO updates', () => {
  beforeEach(() => {
    vi.resetModules()
    invoke.mockReset()
  })

  it('keeps one update active across subscribers and records the returned date', async () => {
    const store = await import('./geodata-updates')
    let complete!: (value: unknown) => void
    invoke.mockImplementation(
      () =>
        new Promise((resolve) => {
          complete = resolve
        }),
    )
    const unsubscribe = store.subscribeGeoData(vi.fn())
    const update = store.updateGeoData()
    unsubscribe()
    const nextScreen = vi.fn()
    const leave = store.subscribeGeoData(nextScreen)
    expect(store.getGeoDataSnapshot().operation).toBe('update')
    await store.updateGeoData()
    await store.refreshGeoDataState()
    expect(invoke).toHaveBeenCalledTimes(1)
    complete({ lastSuccessAt: '2026-10-08T20:00:00Z', busy: false })
    await update
    expect(store.getGeoDataSnapshot()).toMatchObject({
      state: { lastSuccessAt: '2026-10-08T20:00:00Z' },
      operation: null,
      updated: true,
    })
    expect(nextScreen).toHaveBeenCalled()
    leave()
  })

  it('preserves the previous successful date when the core rejects an update', async () => {
    const store = await import('./geodata-updates')
    const state = { lastSuccessAt: '2026-10-01T10:00:00Z', busy: false }
    invoke.mockResolvedValueOnce(state)
    await store.refreshGeoDataState()
    invoke.mockRejectedValueOnce({ detail: 'Download failed' })
    await store.updateGeoData()
    expect(store.getGeoDataSnapshot()).toMatchObject({
      state,
      operation: null,
      updated: false,
      error: { operation: 'update', detail: 'Download failed' },
    })
    invoke.mockResolvedValueOnce(state)
    await store.refreshGeoDataState()
    expect(store.getGeoDataSnapshot().error?.operation).toBe('update')
  })

  it('does not send a duplicate request when an update is already running in the backend', async () => {
    const store = await import('./geodata-updates')
    invoke.mockResolvedValueOnce({ lastSuccessAt: null, busy: true })
    await store.refreshGeoDataState()
    await store.updateGeoData()
    expect(invoke).toHaveBeenCalledTimes(1)
    expect(store.getGeoDataSnapshot().state?.lastSuccessAt).toBeNull()
  })

  it('reports a failed background update without losing the date, and clears it after success', async () => {
    const store = await import('./geodata-updates')
    invoke.mockResolvedValueOnce({
      lastSuccessAt: '2026-10-01T10:00:00Z',
      busy: false,
      lastError: 'Source unavailable',
    })
    await store.refreshGeoDataState()
    expect(store.getGeoDataSnapshot().error).toEqual({
      operation: 'update',
      detail: 'Source unavailable',
    })
    expect(store.getGeoDataSnapshot().state?.lastSuccessAt).toBe(
      '2026-10-01T10:00:00Z',
    )
    invoke.mockResolvedValueOnce({
      lastSuccessAt: '2026-10-08T10:00:00Z',
      busy: false,
      lastError: null,
    })
    await store.refreshGeoDataState()
    expect(store.getGeoDataSnapshot().error).toBeNull()
    expect(store.getGeoDataSnapshot().state?.lastSuccessAt).toBe(
      '2026-10-08T10:00:00Z',
    )
  })
})
