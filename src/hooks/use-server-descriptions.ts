import { getServerDescriptions } from '@/services/cmds'
import { useQuery } from '@/services/query-client'

/**
 * The description the subscription gives each server, by server name. It is read again
 * whenever the running config changes.
 */
export function useServerDescriptions() {
  const { data } = useQuery({
    queryKey: ['getServerDescriptions'],
    queryFn: getServerDescriptions,
  })
  return data
}
