import { useEffect, useSyncExternalStore } from 'react'

import {
  getGeoDataSnapshot,
  refreshGeoDataState,
  subscribeGeoData,
  updateGeoData,
} from '@/services/geodata-updates'

export function useGeoDataUpdates() {
  const data = useSyncExternalStore(subscribeGeoData, getGeoDataSnapshot)

  useEffect(() => {
    void refreshGeoDataState()
  }, [])

  useEffect(() => {
    if (data.operation) return
    const timer = setInterval(
      () => void refreshGeoDataState(),
      data.state?.busy ? 2000 : 5000,
    )
    return () => clearInterval(timer)
  }, [data.state?.busy, data.operation])

  return { ...data, refresh: refreshGeoDataState, update: updateGeoData }
}
