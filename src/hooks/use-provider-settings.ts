import type {
  ProviderOffer,
  ProviderSettingsView,
  RouteAction,
} from '@/services/bindings'
import {
  getProviderSettings,
  resetProviderSetting,
  setProviderSettingsAllowed,
} from '@/services/cmds'
import { mutate } from '@/services/mutate'
import {
  revalidateQuery,
  setCacheData,
  useQuery,
} from '@/services/query-client'
import { revalidateRoutingModules } from '@/services/routing-modules'

export const providerSettingsQueryKey = ['getProviderSettings'] as const

/**
 * `managed`: the setting holds what the subscription set. `differs`: the person
 * chose another value, and the subscription's can be brought back.
 */
export type ProviderMarkState = 'managed' | 'differs' | null

export function sameRoute(a: RouteAction, b: RouteAction) {
  if (a.kind !== 'target' || b.kind !== 'target') return a.kind === b.kind
  return (
    a.name === b.name &&
    a.targetKind === b.targetKind &&
    (a.provider ?? null) === (b.provider ?? null)
  )
}

export function providerMark<T>(
  view: ProviderSettingsView | undefined,
  pick: (values: ProviderOffer) => T | null | undefined,
  current: T,
  equal: (a: T, b: T) => boolean = Object.is,
): ProviderMarkState {
  if (!view?.allowed) return null
  const managed = pick(view.managed)
  if (managed != null && equal(managed, current)) return 'managed'
  const offered = pick(view.offered)
  return offered != null && !equal(offered, current) ? 'differs' : null
}

/** With `quiet` the caller shows the failure itself, so it is thrown instead of a toast. */
async function refresh(
  run: () => Promise<ProviderSettingsView>,
  quiet = false,
) {
  try {
    await mutate(run, {
      id: 'provider-settings',
      onFulfilled: (view) => void setCacheData(providerSettingsQueryKey, view),
      errorNotice: quiet ? false : undefined,
    })
  } catch (error) {
    // Otherwise the funnel has shown the failure; the reads below pick up what applied.
    if (quiet) throw error
  } finally {
    void revalidateQuery(['getVergeConfig'])
    revalidateRoutingModules()
  }
}

export function useProviderSettings() {
  const { data } = useQuery({
    queryKey: providerSettingsQueryKey,
    queryFn: getProviderSettings,
    staleTime: 5000,
  })
  return {
    providerSettings: data,
    resetProviderSetting: (key: string, quiet?: boolean) =>
      refresh(() => resetProviderSetting(key), quiet),
    setProviderSettingsAllowed: (enabled: boolean) =>
      refresh(() => setProviderSettingsAllowed(enabled)),
  }
}
