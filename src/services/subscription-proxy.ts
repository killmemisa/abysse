import { createElement } from 'react'

import { SubscriptionProxyNotice } from '@/components/profile/subscription-proxy-notice'
import { getProfiles, updateProfile } from '@/services/cmds'
import { mutate } from '@/services/mutate'
import { hideNotice, showNotice } from '@/services/notice-service'
import type { TranslationKey } from '@/types/generated/i18n-keys'

/** «VPN only» failed, whether the VPN was not ready or the server did not answer through it. */
export function isSubscriptionProxyError(error: unknown) {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error.code === 'SUBSCRIPTION_PROXY_REQUIRED' ||
      error.code === 'SUBSCRIPTION_UNREACHABLE_VPN')
  )
}

const notices = new Map<string, number>()

export function showSubscriptionProxyFailure(
  key: string,
  retry: () => Promise<unknown>,
  name?: string,
  message?: TranslationKey,
) {
  const old = notices.get(key)
  if (old !== undefined) hideNotice(old)
  const id = showNotice.error(
    createElement(SubscriptionProxyNotice, {
      name,
      message,
      retry,
      dismiss: () => {
        hideNotice(id)
        notices.delete(key)
      },
    }),
    0,
  )
  notices.set(key, id)
}

export function showProfileProxyFailure(
  uid: string,
  name?: string,
  refresh?: () => Promise<unknown>,
  message?: TranslationKey,
) {
  if (name === undefined) {
    void getProfiles()
      .then((profiles) => {
        showProfileProxyFailure(
          uid,
          profiles.items?.find((item) => item.uid === uid)?.name ?? uid,
          refresh,
          message,
        )
      })
      .catch(() => showProfileProxyFailure(uid, uid, refresh, message))
    return
  }
  showSubscriptionProxyFailure(
    uid,
    async () => {
      await mutate(() => updateProfile(uid, undefined, true), {
        id: `update-profile:${uid}`,
        errorNotice: false,
      })
      await refresh?.()
    },
    name,
    message,
  )
}
