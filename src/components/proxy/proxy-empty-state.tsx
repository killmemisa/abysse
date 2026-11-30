import { useLockFn } from 'ahooks'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router'

import { OrbitaIcon } from '@/components/profile/orbita-icon'
import { useSystemState } from '@/hooks/use-system-state'
import { navigationItems } from '@/pages/_navigation-meta'
import { useAppRefreshers } from '@/providers/app-data-context'
import { openLogsDir, restartCore } from '@/services/cmds'
import { mutate } from '@/services/mutate'

import type { ProxyEmptyStateReason } from './proxy-empty-state-model'

const COPY = {
  'no-subscriptions': 'noSubscriptions',
  'inactive-subscription': 'inactive',
  'core-unavailable': 'coreUnavailable',
  'no-proxy-info': 'noGroups',
} as const

export const ProxyEmptyState = ({
  reason,
}: {
  reason: ProxyEmptyStateReason
}) => {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { refreshProxy } = useAppRefreshers()
  const { mutateSystemState } = useSystemState()
  const [restarting, setRestarting] = useState(false)

  const restart = useLockFn(async () => {
    setRestarting(true)
    try {
      await mutate(() => restartCore(), { id: 'restart-core' })
      await Promise.all([refreshProxy(), mutateSystemState()])
    } catch {
      // the funnel already notified
    } finally {
      setRestarting(false)
    }
  })

  const copy = COPY[reason]
  const showProfiles = reason !== 'core-unavailable'
  const showCore = reason === 'core-unavailable' || reason === 'no-proxy-info'

  return (
    <div className="tool-state" role="status">
      <OrbitaIcon name={showCore ? 'alert' : 'layers'} />
      <strong>{t(`tools.groups.empty.${copy}.title`)}</strong>
      <span>{t(`tools.groups.empty.${copy}.hint`)}</span>
      <div className="row-actions">
        {showProfiles && (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => navigate(navigationItems.profiles.path)}
          >
            {t('tools.groups.empty.openProfiles')}
          </button>
        )}
        {showCore && (
          <>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={restarting}
              onClick={() => void restart()}
            >
              <OrbitaIcon
                name="refresh"
                className={restarting ? 'is-spinning' : ''}
              />
              {t('tools.groups.empty.restartCore')}
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => void openLogsDir()}
            >
              <OrbitaIcon name="folder" />
              {t('tools.groups.empty.openLogs')}
            </button>
          </>
        )}
      </div>
    </div>
  )
}
