import './update-dialog.css'

import dayjs from 'dayjs'
import type { CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'

import { BaseDialog } from '@/components/base'
import {
  cancelAppUpdateDownload,
  downloadAppUpdate,
  installAppUpdate,
  useAppUpdate,
} from '@/store/app-update'
import getSystem from '@/utils/get-system'
import parseTraffic from '@/utils/parse-traffic'

const bytes = (value: number) => parseTraffic(value).join(' ')

/** The offered version, what changed in it, its download and its installation. */
export function AppUpdateDialog({
  open,
  onClose,
}: {
  open: boolean
  onClose: () => void
}) {
  const { t } = useTranslation()
  const update = useAppUpdate()
  if (!update?.version) return null
  const { phase, version, current, notes, date, received, total, failure } =
    update
  const ready = phase === 'ready' || phase === 'installing'
  const downloading = phase === 'downloading'
  const share = total ? Math.min(1, received / total) : 0
  return (
    <BaseDialog
      open={open}
      className="app-update-dialog"
      title={t(
        ready
          ? 'layout.components.appUpdate.dialog.readyTitle'
          : 'layout.components.appUpdate.dialog.title',
        { version },
      )}
      okBtn={t(
        ready
          ? 'layout.components.appUpdate.dialog.install'
          : 'layout.components.appUpdate.dialog.update',
      )}
      cancelBtn={t(
        downloading
          ? 'layout.components.appUpdate.dialog.stopDownload'
          : 'layout.components.appUpdate.dialog.later',
      )}
      disableOk={downloading}
      loading={phase === 'checking' || phase === 'installing'}
      onOk={() => void (ready ? installAppUpdate() : downloadAppUpdate())}
      onCancel={downloading ? () => void cancelAppUpdateDownload() : onClose}
      onClose={onClose}
    >
      <p className="app-update-meta">
        {date
          ? t('layout.components.appUpdate.dialog.meta', {
              current,
              date: dayjs(date * 1000).format('D MMMM YYYY'),
            })
          : t('layout.components.appUpdate.dialog.metaNoDate', { current })}
      </p>
      <section
        className="app-update-notes"
        aria-label={t('layout.components.appUpdate.dialog.notes')}
      >
        {notes ? (
          <p>{notes}</p>
        ) : (
          <p className="app-update-empty">
            {t('layout.components.appUpdate.dialog.noNotes')}
          </p>
        )}
      </section>
      {downloading && (
        <div className="app-update-progress">
          <div
            className="app-update-track"
            role="progressbar"
            aria-label={t('layout.components.appUpdate.dialog.downloading')}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={total ? Math.round(share * 100) : undefined}
          >
            <span style={{ '--v': share } as CSSProperties} />
          </div>
          <small>
            {total
              ? t('layout.components.appUpdate.dialog.progress', {
                  received: bytes(received),
                  total: bytes(total),
                })
              : t('layout.components.appUpdate.dialog.progressUnknown', {
                  received: bytes(received),
                })}
          </small>
        </div>
      )}
      {ready && !failure && (
        <p className="app-update-hint">
          {t(
            getSystem() === 'windows'
              ? 'layout.components.appUpdate.dialog.installHintWindows'
              : 'layout.components.appUpdate.dialog.installHintMac',
          )}
        </p>
      )}
      {failure && (
        <p role="alert" className="app-update-failure">
          {t(`layout.components.appUpdate.failure.${failure}`)}
        </p>
      )}
    </BaseDialog>
  )
}
