import { useLockFn } from 'ahooks'
import { useState } from 'react'

import { useAppRefreshers, useProxiesData } from '@/providers/app-data-context'
import { syncRuntimeProviders, updateSubscriptionProvider } from '@/services/cmds'
import { mutate } from '@/services/mutate'
import { showNotice } from '@/services/notice-service'
import { isSubscriptionProxyError } from '@/services/subscription-proxy'
import type { ProxyViewV1 } from '@/types/proxy-view'

export type ProxyProvider = ProxyViewV1['providers'][number]

/** The subscription's providers and their updates; the list draws them under the groups. */
export function useProxyProviders() {
  const { proxyView } = useProxiesData()
  const { refreshProxy } = useAppRefreshers()
  const [updating, setUpdating] = useState<Record<string, boolean>>({})
  const providers = proxyView?.providers ?? []
  const unavailable = proxyView?.providerState === 'unavailable'

  const finish = async () => {
    await refreshProxy()
    void mutate(() => syncRuntimeProviders(), {
      id: 'sync-runtime-providers',
      errorNotice: false,
    })
  }

  const updateOne = useLockFn(async (name: string) => {
    setUpdating((prev) => ({ ...prev, [name]: true }))
    try {
      // True when the «VPN first» route had to fetch the provider past the VPN.
      const { value: pastVpn } = await mutate(
        () => updateSubscriptionProvider(name),
        {
          id: `update-proxy-provider-${name}`,
          errorNotice: false,
        },
      )
      await finish()
      showNotice.success(
        pastVpn
          ? 'proxies.feedback.notifications.provider.updateSuccessPastVpn'
          : 'proxies.feedback.notifications.provider.updateSuccess',
        { name },
      )
    } catch (err) {
      if (isSubscriptionProxyError(err)) showNotice.error(err)
      else
        showNotice.error(
          'proxies.feedback.notifications.provider.updateFailed',
          { name, message: String(err) },
        )
    } finally {
      setUpdating((prev) => ({ ...prev, [name]: false }))
    }
  })

  const updateAll = useLockFn(async () => {
    const names = providers.map(({ name }) => name)
    setUpdating(Object.fromEntries(names.map((name) => [name, true])))
    try {
      let pastVpn = false
      for (const name of names) {
        const updated = await mutate(() => updateSubscriptionProvider(name), {
          id: `update-proxy-provider-${name}`,
          errorNotice: false,
        })
        pastVpn ||= updated.value
        setUpdating((prev) => ({ ...prev, [name]: false }))
      }
      await finish()
      showNotice.success(
        pastVpn
          ? 'proxies.feedback.notifications.provider.allUpdatedPastVpn'
          : 'proxies.feedback.notifications.provider.allUpdated',
      )
    } catch (err) {
      if (isSubscriptionProxyError(err)) showNotice.error(err)
      else
        showNotice.error(
          'proxies.feedback.notifications.provider.genericError',
          { message: String(err) },
        )
    } finally {
      setUpdating({})
    }
  })

  return {
    providers,
    unavailable,
    updating,
    busy: Object.values(updating).some(Boolean),
    updateOne,
    updateAll,
  }
}
