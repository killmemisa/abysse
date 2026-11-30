import type {
  CustomModule,
  RouteAction,
  RoutingModule,
  RoutingModulesView,
  RoutingTarget,
} from '@/services/bindings'
import { saveRoutingModuleSettings } from '@/services/cmds'
import { mutate } from '@/services/mutate'
import { revalidateQuery, revalidateQueryFamily } from '@/services/query-client'

export type {
  BuiltinModule,
  CustomModule,
  RouteAction,
  RouteStatus,
  RoutingInventory,
  RoutingModule,
  RoutingModulesView,
  RoutingSettings,
  RoutingTarget,
} from '@/services/bindings'

const queryName = 'getRoutingModules'
export const routingModulesQueryKey = (profileUid: string) =>
  [queryName, profileUid] as const

export const revalidateRoutingModules = (profileUid?: string) =>
  profileUid === undefined
    ? revalidateQueryFamily(queryName)
    : revalidateQuery(routingModulesQueryKey(profileUid))

export function routeThroughTarget(target: RoutingTarget): RouteAction {
  return {
    kind: 'target',
    name: target.name,
    targetKind: target.kind,
    provider: target.provider,
  }
}

export function createCustomRoutingModule(
  custom: CustomModule,
  action: RouteAction = { kind: 'subscription' },
): RoutingModule {
  return { id: `custom-${crypto.randomUUID()}`, action, custom, pin: null }
}

export async function saveRoutingModules(
  original: Pick<RoutingModulesView, 'profileUid' | 'settings'>,
  modules: RoutingModule[],
) {
  const { profileUid, settings } = original
  const { value } = await mutate(
    () =>
      saveRoutingModuleSettings(profileUid, {
        revision: settings.revision,
        modules,
      }),
    {
      id: `routing-modules:${profileUid}`,
      revalidate: [routingModulesQueryKey(profileUid)],
      errorNotice: false,
    },
  )
  return value
}
