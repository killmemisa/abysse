import type { GeoDataUpdateState } from '@/services/bindings'
import { getGeodataUpdateState, updateGeodata } from '@/services/cmds'
import { mutate } from '@/services/mutate'
import { errorDetail } from '@/services/notice-service'

export type { GeoDataUpdateState } from '@/services/bindings'

interface Snapshot {
  state: GeoDataUpdateState | null
  operation: 'load' | 'update' | null
  error: { operation: 'load' | 'update'; detail: string } | null
  updated: boolean
}

let snapshot: Snapshot = {
  state: null,
  operation: null,
  error: null,
  updated: false,
}
const subscribers = new Set<() => void>()
export const subscribeGeoData = (callback: () => void) => {
  subscribers.add(callback)
  return () => subscribers.delete(callback)
}
export const getGeoDataSnapshot = () => snapshot
const publish = (patch: Partial<Snapshot>) => {
  snapshot = { ...snapshot, ...patch }
  subscribers.forEach((callback) => callback())
}

export async function refreshGeoDataState() {
  if (snapshot.operation) return
  publish({ operation: 'load' })
  try {
    const state = await getGeodataUpdateState()
    publish({
      state,
      error: state.lastError
        ? { operation: 'update', detail: state.lastError }
        : snapshot.error?.operation === 'load' ||
            state.lastSuccessAt !== snapshot.state?.lastSuccessAt
          ? null
          : snapshot.error,
    })
  } catch (error) {
    publish({ error: { operation: 'load', detail: errorDetail(error) } })
  } finally {
    publish({ operation: null })
  }
}

export async function updateGeoData() {
  if (snapshot.operation || snapshot.state?.busy) return
  publish({ operation: 'update', error: null, updated: false })
  try {
    const { value: state } = await mutate(() => updateGeodata(), {
      id: 'update-geodata',
      errorNotice: false,
    })
    publish({ state, updated: true })
  } catch (error) {
    publish({ error: { operation: 'update', detail: errorDetail(error) } })
  } finally {
    publish({ operation: null })
  }
}
