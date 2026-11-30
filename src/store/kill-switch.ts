import { useSyncExternalStore } from 'react'

import type { KillSwitchState } from '@/services/bindings'
import { applyKillSwitchIntent, readKillSwitchState } from '@/services/kill-switch'

export type KillSwitchSnapshot =
  | { phase: 'reading' | 'applying' | 'unreachable' }
  | { phase: 'ready'; state: KillSwitchState }

const listeners = new Set<() => void>()
let snapshot: KillSwitchSnapshot = { phase: 'reading' }
let generation = 0
let pendingRead: Promise<void> | undefined
let pendingIntents = 0
let timer: ReturnType<typeof window.setInterval> | undefined

export const getKillSwitchSnapshot = () => snapshot

function publish(next: KillSwitchSnapshot) {
  snapshot = next
  for (const listener of listeners) listener()
}

/** A broken WebView bridge also invalidates the previously displayed confirmation. */
export function refreshKillSwitchState(): Promise<void> {
  if (pendingIntents) return Promise.resolve()
  if (pendingRead) return pendingRead
  const request = ++generation
  if (snapshot.phase !== 'reading') publish({ phase: 'reading' })
  pendingRead = readKillSwitchState()
    .then((state) => {
      if (generation === request) publish({ phase: 'ready', state })
    })
    .catch(() => {
      if (generation === request) publish({ phase: 'unreachable' })
    })
    .finally(() => {
      if (generation === request) pendingRead = undefined
    })
  return pendingRead
}

/** A lifecycle/config event makes an already-started read too old for this transition. */
export function invalidateKillSwitchState() {
  if (pendingIntents) return
  generation++
  pendingRead = undefined
  publish({ phase: 'reading' })
  if (listeners.size) void refreshKillSwitchState()
}

export async function setKillSwitchEnabled(enabled: boolean): Promise<void> {
  const request = ++generation
  pendingRead = undefined
  pendingIntents++
  publish({ phase: 'applying' })
  try {
    const state = await applyKillSwitchIntent(enabled)
    if (generation === request) publish({ phase: 'ready', state })
  } finally {
    pendingIntents--
    // The backend can complete a service operation before a later save fails.
    // Re-read both independently even when the UI receives a rejected intent.
    if (!pendingIntents) await refreshKillSwitchState()
  }
}

function refreshWhenVisible() {
  if (document.visibilityState === 'visible') void refreshKillSwitchState()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  if (listeners.size === 1) {
    if (!pendingIntents) publish({ phase: 'reading' })
    void refreshKillSwitchState()
    timer = window.setInterval(refreshWhenVisible, 5_000)
    window.addEventListener('focus', refreshWhenVisible)
    document.addEventListener('visibilitychange', refreshWhenVisible)
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size) return
    window.clearInterval(timer)
    window.removeEventListener('focus', refreshWhenVisible)
    document.removeEventListener('visibilitychange', refreshWhenVisible)
    if (!pendingIntents) {
      generation++
      pendingRead = undefined
      snapshot = { phase: 'reading' }
    }
  }
}

/** First subscriber opens a fresh observation; the last one stops polling. */
export const useKillSwitchState = () => useSyncExternalStore(subscribe, getKillSwitchSnapshot)
