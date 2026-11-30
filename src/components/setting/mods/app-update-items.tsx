import dayjs from 'dayjs'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { AppUpdateDialog } from '@/components/abysse/update-dialog'
import { Switch } from '@/components/base'
import { useVerge } from '@/hooks/use-verge'
import { checkAppUpdate, useAppUpdate } from '@/store/app-update'

import { GuardState } from './guard-state'
import { SettingItem } from './setting-comp'

const KEY = 'settings.components.verge.advanced'

/** The person's own check, what the last check found, and the automatic checks. */
export function AppUpdateItems({
  onError,
}: {
  onError?: (error: Error) => void
}) {
  const { t } = useTranslation()
  const update = useAppUpdate()
  const { verge, patchVerge, mutateVerge } = useVerge()
  const [open, setOpen] = useState(false)
  const autoLabel = t(`${KEY}.fields.autoCheckUpdates`)
  const offered = !!update?.version && update.phase !== 'idle'
  const status = !update
    ? undefined
    : !update.configured
      ? t('layout.components.appUpdate.failure.notConfigured')
      : update.phase === 'checking'
        ? t(`${KEY}.notifications.updateChecking`)
        : update.failure
          ? t(`layout.components.appUpdate.failure.${update.failure}`)
          : update.phase === 'ready'
            ? t(`${KEY}.notifications.updateReady`, { version: update.version })
            : offered
              ? t(`${KEY}.notifications.updateAvailable`, {
                  version: update.version,
                })
              : update.checkedAt
                ? t(`${KEY}.notifications.updateLatest`, {
                    time: dayjs(update.checkedAt * 1000).fromNow(),
                  })
                : t(`${KEY}.notifications.updateNeverChecked`)
  return (
    <>
      {/* An offered version is the row itself: it opens what's new, the download and the installation. */}
      <SettingItem
        label={offered && status ? status : t(`${KEY}.fields.checkUpdates`)}
        secondary={offered ? t('settings.orbita.about.whatsNew') : status}
        onClick={
          update?.configured
            ? () => (offered ? setOpen(true) : checkAppUpdate())
            : undefined
        }
      />
      {update?.configured && (
        <SettingItem
          label={autoLabel}
          secondary={t(`${KEY}.tooltips.autoCheckUpdates`)}
        >
          <GuardState
            value={verge?.abysse_update_check ?? true}
            valueProps="checked"
            onCatch={onError}
            onFormat={(_event: unknown, checked: boolean) => checked}
            onChange={(checked) =>
              mutateVerge({ ...verge, abysse_update_check: checked }, false)
            }
            onGuard={(checked) => patchVerge({ abysse_update_check: checked })}
          >
            <Switch
              edge="end"
              slotProps={{ input: { 'aria-label': autoLabel } }}
            />
          </GuardState>
        </SettingItem>
      )}
      <AppUpdateDialog open={open} onClose={() => setOpen(false)} />
    </>
  )
}
