import { Alert, Box, LinearProgress, Typography } from '@mui/material'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { BaseDialog } from '@/components/base'
import { OrbitaIcon } from '@/components/profile/orbita-icon'
import { useCoreUpdates } from '@/hooks/use-core-updates'

import { SettingList } from './mods/setting-comp'

const errorKeys = {
  load: 'settings.sections.coreUpdates.errors.load',
  check: 'settings.sections.coreUpdates.errors.check',
  install: 'settings.sections.coreUpdates.errors.install',
  rollback: 'settings.sections.coreUpdates.errors.rollback',
} as const

const progressKeys = {
  load: 'settings.sections.coreUpdates.progress.load',
  check: 'settings.sections.coreUpdates.progress.check',
  install: 'settings.sections.coreUpdates.progress.install',
  rollback: 'settings.sections.coreUpdates.progress.rollback',
} as const

export default function SettingCoreUpdates() {
  const { t } = useTranslation()
  const {
    state,
    release,
    operation,
    error,
    outcome,
    check,
    install,
    rollback,
    refreshState,
  } = useCoreUpdates()
  const [confirmation, setConfirmation] = useState<{
    operation: 'install' | 'rollback'
    version: string
  } | null>(null)
  const busy = operation !== null || state?.busy === true
  const changing = operation === 'install' || operation === 'rollback'
  const updateAvailable =
    release?.updateAvailable && release.latestVersion !== state?.currentVersion
  const stuck = !state || state.busy || error?.operation === 'load'
  const closeConfirmation = () => {
    if (!changing) setConfirmation(null)
  }

  const confirmChange = async () => {
    if (!confirmation || busy) return
    if (confirmation.operation === 'install')
      await install(confirmation.version)
    else await rollback()
    setConfirmation(null)
  }

  // One line says where the core stands: at work, failed, just changed, or
  // what the last check found.
  const status = busy
    ? {
        tone: 'is-run',
        title: t(
          operation
            ? progressKeys[operation]
            : 'settings.sections.coreUpdates.progress.busy',
        ),
        note: changing ? t('settings.sections.coreUpdates.interruption') : '',
      }
    : error
      ? {
          tone: 'is-bad',
          title: t(errorKeys[error.operation]),
          note: error.detail,
        }
      : outcome
        ? {
            tone: 'is-ok',
            title: t(
              outcome.operation === 'install'
                ? 'settings.sections.coreUpdates.installed'
                : 'settings.sections.coreUpdates.rolledBack',
              { version: outcome.report.to },
            ),
            note: '',
          }
        : updateAvailable && release
          ? {
              tone: 'is-new',
              title: t('settings.sections.coreUpdates.available', {
                version: release.latestVersion,
              }),
              note: t('settings.sections.coreUpdates.interruption'),
            }
          : release
            ? {
                tone: 'is-ok',
                title: t('settings.sections.coreUpdates.upToDate'),
                note: '',
              }
            : {
                tone: '',
                title: t('settings.sections.coreUpdates.notChecked'),
                note: '',
              }

  return (
    <>
      <SettingList title={t('settings.sections.coreUpdates.title')}>
        <div className="srow-set core-head">
          <span className="srow-ic">
            <OrbitaIcon name="cpu" />
          </span>
          <span className="srow-set-copy">
            <strong>
              Mihomo
              <span className="chip">
                {t('settings.sections.coreUpdates.stable')}
              </span>
            </strong>
            <small>{t('settings.sections.coreUpdates.description')}</small>
          </span>
        </div>
        <div className="srow-set">
          <span className="srow-set-copy">
            <strong>{t('settings.sections.coreUpdates.current')}</strong>
          </span>
          <span className="core-version">{state?.currentVersion || '—'}</span>
        </div>
        <div className="srow-set">
          <span className="srow-set-copy">
            <strong>{t('settings.sections.coreUpdates.previous')}</strong>
          </span>
          {state?.canRollback && state.previousVersion ? (
            <div className="row-actions">
              <span className="core-version">{state.previousVersion}</span>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={busy}
                onClick={() =>
                  setConfirmation({
                    operation: 'rollback',
                    version: state.previousVersion!,
                  })
                }
              >
                <OrbitaIcon name="reset" />
                {t('settings.sections.coreUpdates.rollback', {
                  version: state.previousVersion,
                })}
              </button>
            </div>
          ) : (
            <span className="core-version is-none">
              {t('settings.sections.coreUpdates.noBackup')}
            </span>
          )}
        </div>
        <div className="srow-set srow-status">
          <span className="srow-set-copy" role="status" aria-live="polite">
            <strong>
              <span className={`status-dot-sm ${status.tone}`} />
              {status.title}
            </strong>
            {status.note && (
              <small className={error && !busy ? 'core-detail' : undefined}>
                {status.note}
              </small>
            )}
            {busy && <span className="core-progress" aria-hidden="true" />}
          </span>
          <div className="row-actions">
            {stuck ? (
              <button
                type="button"
                className="btn btn-ghost btn-sm srow-control"
                disabled={operation !== null}
                onClick={() => void refreshState()}
              >
                <OrbitaIcon name="refresh" />
                {t('settings.sections.coreUpdates.refresh')}
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-ghost btn-sm srow-control"
                disabled={busy}
                onClick={() => void check()}
              >
                <OrbitaIcon name="refresh" />
                {t('settings.sections.coreUpdates.check')}
              </button>
            )}
            {updateAvailable && release && (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={busy || !state}
                onClick={() =>
                  setConfirmation({
                    operation: 'install',
                    version: release.latestVersion,
                  })
                }
              >
                <OrbitaIcon name="down" />
                {t('settings.sections.coreUpdates.install', {
                  version: release.latestVersion,
                })}
              </button>
            )}
          </div>
        </div>
      </SettingList>

      <BaseDialog
        open={confirmation !== null}
        title={t(
          confirmation?.operation === 'rollback'
            ? 'settings.sections.coreUpdates.confirmRollback'
            : 'settings.sections.coreUpdates.confirmInstall',
        )}
        okBtn={
          confirmation?.operation === 'rollback'
            ? t('settings.sections.coreUpdates.rollback', {
                version: confirmation.version,
              })
            : t('settings.sections.coreUpdates.install', {
                version: confirmation?.version ?? '',
              })
        }
        cancelBtn={t('shared.actions.cancel')}
        loading={changing}
        disableCancel={changing}
        onOk={() => void confirmChange()}
        onClose={closeConfirmation}
        onCancel={closeConfirmation}
      >
        <Typography variant="body2" sx={{ mb: 1.5 }}>
          {confirmation?.operation === 'rollback'
            ? t('settings.sections.coreUpdates.rollbackNotice', {
                version: confirmation.version,
              })
            : t('settings.sections.coreUpdates.installNotice', {
                from: state?.currentVersion ?? '—',
                to: confirmation?.version ?? '',
              })}
        </Typography>
        <Alert severity="info">
          {t('settings.sections.coreUpdates.interruption')}
        </Alert>
        <Typography color="text.secondary" variant="body2" sx={{ mt: 1.5 }}>
          {t('settings.sections.coreUpdates.windowsApproval')}
        </Typography>
        {changing && (
          <Box role="status" aria-live="polite" sx={{ mt: 2 }}>
            <Typography variant="body2" sx={{ mb: 1 }}>
              {t(progressKeys[operation])}
            </Typography>
            <LinearProgress
              aria-label={t('settings.sections.coreUpdates.title')}
            />
          </Box>
        )}
      </BaseDialog>
    </>
  )
}
