import { useMemo } from 'react'

import {
  followsAddress,
  originCountry,
  placePoint,
  type CountryPoint,
} from '@/components/orbita/countries'

import { useLocalNetwork } from './use-network-info'

/**
 * Where the globe draws the user: by default the place of the user's own
 * address, a chosen country otherwise. Until the address has been found there
 * is no place, and the globe draws no point for the user.
 */
export function useGlobeOrigin(
  choice: string | null | undefined,
  language: string,
  /** The address may be asked once now: a subscription has been added. */
  ask: boolean,
) {
  const auto = followsAddress(choice)
  const local = useLocalNetwork(language, ask)
  const found = placePoint(local.data?.info)
  const [code, lat, lon] = [found?.code, found?.lat, found?.lon]
  const origin = useMemo<CountryPoint | null>(() => {
    if (!auto) return originCountry(choice)
    return code !== undefined && lat !== undefined && lon !== undefined
      ? { code, lat, lon }
      : null
  }, [auto, choice, code, lat, lon])
  return { origin, auto, local }
}
