import { getRoutingModules } from '@/services/cmds'
import { useQuery } from '@/services/query-client'
import { routingModulesQueryKey } from '@/services/routing-modules'

export function useRoutingModules(profileUid?: string | null) {
  const uid = profileUid ?? ''
  return useQuery({
    queryKey: routingModulesQueryKey(uid),
    queryFn: () => getRoutingModules(uid),
    enabled: uid.length > 0,
  })
}
