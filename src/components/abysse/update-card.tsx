import { type CSSProperties, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { useAppUpdate } from '@/store/app-update'

import { StudioIcon } from './studio-icon'
import { AppUpdateDialog } from './update-dialog'

const SHOWN = new Set([
  'checking',
  'available',
  'downloading',
  'ready',
  'installing',
])

/** Stands over the version while a newer one is offered, and opens the update sheet. */
export function AbysseUpdateCard() {
  const { t } = useTranslation()
  const update = useAppUpdate()
  const [open, setOpen] = useState(false)
  if (!update?.configured || !update.version || !SHOWN.has(update.phase)) {
    return null
  }
  const { phase, version, received, total, failure } = update
  const share = total ? Math.min(1, received / total) : 0
  const key = 'layout.components.appUpdate.card'
  const [title, detail] =
    phase === 'downloading'
      ? [
          t(`${key}.downloading`, { version }),
          total
            ? t(`${key}.percent`, { percent: Math.floor(share * 100) })
            : t(`${key}.starting`),
        ]
      : phase === 'ready'
        ? [
            t(`${key}.ready`),
            failure ? t(`${key}.failed`) : t(`${key}.readyHint`, { version }),
          ]
        : phase === 'installing'
          ? [t(`${key}.installing`, { version }), t(`${key}.installingHint`)]
          : [
              t(`${key}.available`, { version }),
              failure ? t(`${key}.failed`) : t(`${key}.availableHint`),
            ]
  return (
    <>
      <button
        type="button"
        className="abysse-update"
        data-phase={phase}
        data-failed={failure ? 'true' : undefined}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <StudioIcon name="download" strokeWidth="1.6" />
        <span className="abysse-update-copy">
          <strong>{title}</strong>
          <small>{detail}</small>
        </span>
        {phase === 'downloading' && (
          <span className="abysse-update-track" aria-hidden="true">
            <span style={{ '--v': share } as CSSProperties} />
          </span>
        )}
      </button>
      <AppUpdateDialog open={open} onClose={() => setOpen(false)} />
    </>
  )
}
