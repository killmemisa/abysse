import { getRegionExits } from '@/services/cmds'
import { useQuery } from '@/services/query-client'

export const regionExitsKey = (profileUid: string) =>
  ['regionExits', profileUid] as const

/**
 * Exit countries a region check measured for the nodes of a profile. Reading
 * them asks the network nothing: they come from a local file.
 */
export function useRegionExits(profileUid: string | null | undefined) {
  const { data } = useQuery({
    queryKey: regionExitsKey(profileUid ?? ''),
    queryFn: () => (profileUid ? getRegionExits(profileUid) : []),
    refetchOnWindowFocus: false,
    staleTime: Infinity,
  })
  return data
}
