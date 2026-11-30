import { useSyncExternalStore } from 'react'

import { onCoreInterruption, type CoreInterruption } from '@/services/bus'

export type ObservedInterruption = CoreInterruption & { at: number }

const listeners = new Set<() => void>()
let last: ObservedInterruption | null = null

function publish(next: ObservedInterruption | null) {
  last = next
  for (const listener of listeners) listener()
}

/**
 * Registered once at the root of the main window. The desktop notice belongs
 * to the backend; this keeps the incident for what the window itself shows.
 */
export const watchCoreInterruptions = () =>
  onCoreInterruption((event) => publish({ ...event, at: Date.now() }))

/** The core is running again: the incident is over. */
export function settleCoreInterruption() {
  if (last) publish(null)
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export const useLastCoreInterruption = () =>
  useSyncExternalStore(subscribe, () => last)
