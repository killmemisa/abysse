import { useEffect, useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'

import { ABYSSE_PING_COOLDOWN } from '@/services/abysse-ping'
import delayManager from '@/services/delay'

export function useAbyssePing() {
  const { t } = useTranslation()
  const state = useSyncExternalStore(
    delayManager.ping.subscribe,
    delayManager.ping.getSnapshot,
  )
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!state.cooldownUntil) return
    const timer = setInterval(() => {
      const time = Date.now()
      setNow(time)
      if (time >= state.cooldownUntil) clearInterval(timer)
    }, 200)
    return () => clearInterval(timer)
  }, [state.cooldownUntil])
  const seconds = Math.min(
    ABYSSE_PING_COOLDOWN / 1000,
    Math.max(0, Math.ceil((state.cooldownUntil - now) / 1000)),
  )
  return {
    ...state,
    seconds,
    blocked: state.running || seconds > 0,
    label: state.running
      ? t('settings.sections.serverCheck.progress', {
          completed: state.completed,
          total: state.total,
        })
      : seconds
        ? t('settings.sections.serverCheck.retryIn', { seconds })
        : 'Abysse Ping',
  }
}
