import { useSyncExternalStore } from 'react'

import { getConnectionSince } from '@/services/cmds'

// When the connection came up. The backend keeps the moment the core came up with the
// tunnel or the system proxy, so a window first opened later (a silent start) still
// counts from there. A drop this window saw (connected, then not: a lost server, another
// server, the core lost) starts a new session when the server answers again; a newer
// start of the backend's wins over it.
const listeners = new Set<() => void>()
let connected = false
let dropped = false
// When this window saw the connection come up, for a backend that names no start.
let seenAt: number | null = null
let recoveredAt: number | null = null
// The backend's start: undefined until it answers, null when it names none.
let coreAt: number | null | undefined
let asked = 0
let since: number | null = null

function publish() {
  const base = coreAt === undefined ? undefined : (coreAt ?? seenAt)
  const next = !connected
    ? null
    : base == null
      ? recoveredAt
      : recoveredAt === null
        ? base
        : Math.max(base, recoveredAt)
  if (next === since) return
  since = next
  for (const listener of listeners) listener()
}

/** Home's honest state: the tunnel is up and the server answered (or traffic goes direct). */
export function observeConnection(next: boolean) {
  if (next === connected) return
  if (next) {
    seenAt = Date.now()
    if (dropped) recoveredAt = seenAt
    dropped = false
  } else {
    dropped = true
  }
  connected = next
  publish()
}

/** Asks the backend when the connection came up: whenever the tunnel or the system proxy comes up, or the core starts anew. */
export async function learnConnectionStart() {
  const turn = ++asked
  let at: number | null
  try {
    const value = await getConnectionSince()
    at = value ? Date.parse(value) : null
  } catch {
    at = null
  }
  if (turn !== asked) return
  coreAt = at === null || Number.isNaN(at) ? null : at
  publish()
}

/** The tunnel and the system proxy are both down: the backend's start no longer holds. */
export function forgetConnectionStart() {
  asked += 1
  coreAt = undefined
  publish()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export const connectedSince = () => since

export const useConnectedSince = () =>
  useSyncExternalStore(subscribe, connectedSince)
