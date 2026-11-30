import { useTranslation } from 'react-i18next'

import { useKillSwitchState } from '@/store/kill-switch'

/**
 * What is known about the Kill switch while the connection is interrupted.
 * Mounted only then: it keeps the protection state under observation.
 */
export function InterruptedProtection() {
  const { t } = useTranslation()
  const snapshot = useKillSwitchState()
  const state = snapshot.phase === 'ready' ? snapshot.state : null
  const known =
    state &&
    (state.lastOperation !== 'unknown' ||
      (!state.selected && !state.needsRecovery))
  return (
    <p className="status-note" role="status">
      {!state || !known
        ? t('home.abysse.protection.unknown')
        : state.lastOperation === 'applied'
          ? t('home.abysse.protection.applied')
          : t('home.abysse.protection.off')}
    </p>
  )
}
