import type { useTranslation } from 'react-i18next'

import type { ProfileFingerprint } from '@/services/cmds'

export const FINGERPRINT_LABELS = {
  subscription: 'profiles.modals.fingerprint.subscription',
  firefox: 'profiles.modals.fingerprint.firefox',
  safari: 'profiles.modals.fingerprint.safari',
  compatible: 'profiles.modals.fingerprint.compatible',
} as const

/** What the subscription card names the chosen fingerprint. */
export const fingerprintName = (
  t: ReturnType<typeof useTranslation>['t'],
  fingerprint: ProfileFingerprint,
) => t(FINGERPRINT_LABELS[fingerprint])
