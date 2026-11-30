import { useSyncExternalStore } from 'react'

import type { AppUpdateState } from '@/services/bindings'
import {
  cancelAppUpdateDownload as cancelDownload,
  checkAppUpdate as check,
  downloadAppUpdate as download,
  getAppUpdateState,
  installAppUpdate as install,
} from '@/services/cmds'
import { mutate } from '@/services/mutate'

export type {
  AppUpdateFailure,
  AppUpdatePhase,
  AppUpdateState,
} from '@/services/bindings'

const listeners = new Set<() => void>()
let snapshot: AppUpdateState | null = null
let pendingRead: Promise<void> | undefined

export const getAppUpdateSnapshot = () => snapshot

/** Replies and events carry the backend's revision, so an older one never replaces a newer one. */
export function receiveAppUpdate(next: AppUpdateState) {
  if (snapshot && next.revision < snapshot.revision) return
  snapshot = next
  for (const listener of listeners) listener()
}

export function refreshAppUpdate(): Promise<void> {
  pendingRead ??= getAppUpdateState()
    .then(receiveAppUpdate)
    .catch(() => {})
    .finally(() => {
      pendingRead = undefined
    })
  return pendingRead
}

/** Failures travel in the state; a broken bridge is answered by reading it again. */
async function run(id: string, invoke: () => Promise<AppUpdateState>) {
  try {
    const { value } = await mutate(invoke, { id, errorNotice: false })
    receiveAppUpdate(value)
  } catch {
    await refreshAppUpdate()
  }
}

export const checkAppUpdate = () => run('app-update-check', check)
export const downloadAppUpdate = () => run('app-update-download', download)
export const installAppUpdate = () => run('app-update-install', install)
export const cancelAppUpdateDownload = () =>
  mutate(cancelDownload, {
    id: 'app-update-cancel',
    errorNotice: false,
  }).catch(() => {})

function subscribe(listener: () => void) {
  listeners.add(listener)
  if (listeners.size === 1) void refreshAppUpdate()
  return () => {
    listeners.delete(listener)
  }
}

export const useAppUpdate = () =>
  useSyncExternalStore(subscribe, getAppUpdateSnapshot)
