import { useEffect, useSyncExternalStore } from 'react'

import {
  checkCoreUpdate,
  getCoreUpdateState,
  installCoreUpdate,
  rollbackCoreUpdate,
  type CoreUpdateCheck,
  type CoreUpdateState,
  type CoreUpgradeReport,
} from '@/services/core-updates'
import { revalidateQueries } from '@/services/query-client'

type Operation = 'load' | 'check' | 'install' | 'rollback'

interface CoreUpdateSnapshot {
  state: CoreUpdateState | null
  release: CoreUpdateCheck | null
  operation: Operation | null
  error: { operation: Operation; detail: string } | null
  outcome: {
    operation: 'install' | 'rollback'
    report: CoreUpgradeReport
  } | null
}

// Keep the operation visible when the user switches settings categories.
let snapshot: CoreUpdateSnapshot = {
  state: null,
  release: null,
  operation: null,
  error: null,
  outcome: null,
}
const subscribers = new Set<() => void>()
const subscribe = (callback: () => void) => {
  subscribers.add(callback)
  return () => subscribers.delete(callback)
}
const getSnapshot = () => snapshot
const publish = (patch: Partial<CoreUpdateSnapshot>) => {
  snapshot = { ...snapshot, ...patch }
  subscribers.forEach((callback) => callback())
}

const errorDetail = (error: unknown): string => {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  if (typeof error === 'object' && error !== null && 'detail' in error) {
    return String(error.detail)
  }
  return String(error)
}

const refreshState = async () => {
  if (snapshot.operation !== null) return
  publish({ operation: 'load' })
  try {
    const state = await getCoreUpdateState()
    publish({
      state,
      error: snapshot.error?.operation === 'load' ? null : snapshot.error,
    })
  } catch (error) {
    publish({
      state: null,
      error: snapshot.error ?? {
        operation: 'load',
        detail: errorDetail(error),
      },
    })
  } finally {
    publish({ operation: null })
  }
}

const check = async () => {
  if (snapshot.operation !== null || snapshot.state?.busy) return
  publish({ operation: 'check', error: null, outcome: null, release: null })
  try {
    const release = await checkCoreUpdate()
    publish({ release, state: release })
  } catch (error) {
    publish({ error: { operation: 'check', detail: errorDetail(error) } })
  } finally {
    publish({ operation: null })
  }
}

const change = async (operation: 'install' | 'rollback', version?: string) => {
  if (snapshot.operation !== null || !snapshot.state || snapshot.state.busy)
    return
  if (
    operation === 'install' &&
    (!version || version !== snapshot.release?.latestVersion)
  )
    return
  if (operation === 'rollback' && !snapshot.state?.canRollback) return
  publish({ operation, error: null, outcome: null })
  try {
    const report =
      operation === 'install'
        ? await installCoreUpdate(version!)
        : await rollbackCoreUpdate()
    publish({ outcome: { operation, report }, release: null })
    void revalidateQueries([
      ['getVersion'],
      ['getClashInfo'],
      ['getRuntimeConfig'],
      ['getRuntimeState'],
    ]).catch(() => {})
  } catch (error) {
    publish({ error: { operation, detail: errorDetail(error) } })
  } finally {
    publish({ operation: null })
    await refreshState()
  }
}

export function useCoreUpdates() {
  const data = useSyncExternalStore(subscribe, getSnapshot)

  useEffect(() => {
    void refreshState()
  }, [])

  useEffect(() => {
    if (!data.state?.busy || data.operation !== null) return
    const timer = setTimeout(() => void refreshState(), 2000)
    return () => clearTimeout(timer)
  }, [data.state?.busy, data.operation])

  return {
    ...data,
    refreshState,
    check,
    install: (version: string) => change('install', version),
    rollback: () => change('rollback'),
  }
}
