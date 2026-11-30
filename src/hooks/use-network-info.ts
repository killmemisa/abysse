import { useState } from 'react'

import {
  getExitNetworkInfo,
  getLocalNetworkInfo,
  type LookupFailure,
  type NetworkLookup,
} from '@/services/cmds'
import { revalidateQueryFamily, useQuery } from '@/services/query-client'

/** An exit address keeps its provider and place for a long time; the card can refresh it. */
const KEEP_MS = 30 * 60 * 1000
const LOCAL = 'localNetwork'

/**
 * The user's own address, provider and place, as the backend keeps them. It is
 * asked past the VPN only when `ask` and it never was: by default once, after
 * the first subscription is added.
 */
export function useLocalNetwork(language: string, ask: boolean) {
  return useQuery<NetworkLookup>({
    queryKey: [LOCAL, ask],
    queryFn: () => getLocalNetworkInfo(language, ask ? 'once' : 'saved'),
    staleTime: Infinity,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })
}

/** Asks the user's own address now and shows the answer everywhere it is read. */
export async function refreshLocalNetwork(language: string) {
  const lookup = await getLocalNetworkInfo(language, 'refresh')
  await revalidateQueryFamily(LOCAL)
  return lookup
}

/** A refresh started from a card or the settings, and why it failed if it did. */
export function useLocalRefresh(language: string) {
  const [refreshing, setRefreshing] = useState(false)
  const [failure, setFailure] = useState<LookupFailure | null>(null)
  const refresh = async () => {
    setRefreshing(true)
    setFailure(null)
    try {
      const lookup = await refreshLocalNetwork(language)
      setFailure(lookup.failure)
    } catch {
      setFailure('noAnswer')
    } finally {
      setRefreshing(false)
    }
  }
  return { refresh, refreshing, failure }
}

/** The exit address of a node, asked through that node. */
export function useExitNetwork(
  profileUid: string | undefined,
  node: string | undefined,
  language: string,
  enabled: boolean,
) {
  return useQuery<NetworkLookup>({
    queryKey: ['exitNetwork', profileUid ?? '', node ?? '', language],
    queryFn: async () => {
      const lookup = await getExitNetworkInfo(
        { profileUid: profileUid ?? '', node: node ?? '' },
        language,
      )
      // A region check holds the route for a while: ask again a little later.
      if (lookup.failure === 'busy') throw new Error('region check running')
      return lookup
    },
    enabled: enabled && !!profileUid && !!node,
    staleTime: KEEP_MS,
    retry: 4,
    retryDelay: 6000,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })
}
