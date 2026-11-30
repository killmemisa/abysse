import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'

import { refreshLocalNetwork } from './use-network-info'
import { useSystemState } from './use-system-state'
import { useVerge } from './use-verge'

/**
 * With the setting on, the user's own address is asked again each time the
 * proxy starts: the core runs while TUN or the system proxy is wanted. Off by
 * default: then it is asked once, after the first subscription is added.
 */
export function useNetworkLookupOnConnect() {
  const { verge } = useVerge()
  const { runState } = useSystemState()
  const { i18n } = useTranslation()
  const language = i18n.resolvedLanguage || 'en'
  const enabled = !!verge?.abysse_network_lookup_on_connect
  const started =
    runState.mode !== 'NotRunning' &&
    !!(verge?.enable_tun_mode || verge?.enable_system_proxy)
  const startedRef = useRef(false)
  useEffect(() => {
    const starting = started && !startedRef.current
    startedRef.current = started
    if (enabled && starting) void refreshLocalNetwork(language).catch(() => {})
  }, [enabled, started, language])
}
