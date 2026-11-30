import { IconButton, Tooltip } from '@mui/material'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { useTranslation } from 'react-i18next'
import useSWR from 'swr'

import { StudioIcon } from '@/components/abysse/studio-icon'
import { Switch, TooltipIcon } from '@/components/base'
import { useVerge } from '@/hooks/use-verge'
import { getSubscriptionHwid } from '@/services/cmds'
import { showNotice } from '@/services/notice-service'

import { GuardState } from './mods/guard-state'
import { SettingItem } from './mods/setting-comp'

export function SettingHwid() {
  const { t } = useTranslation()
  const { verge, patchVerge } = useVerge()
  const {
    data: hwid,
    error,
    mutate,
  } = useSWR('subscription-hwid', getSubscriptionHwid, {
    revalidateOnFocus: false,
    shouldRetryOnError: false,
  })
  const label = t('settings.sections.system.fields.subscriptionHwid')
  return (
    <SettingItem
      label={label}
      secondary={
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <span
            style={{
              fontVariantNumeric: 'tabular-nums',
              letterSpacing: '0.04em',
            }}
          >
            HWID:{' '}
            {hwid ||
              (error ? t('settings.subscriptionUpdates.hwidUnavailable') : '—')}
          </span>
          <Tooltip
            title={
              error
                ? t('shared.actions.retry')
                : t('settings.subscriptionUpdates.copyHwid')
            }
          >
            <span>
              <IconButton
                aria-label={
                  error
                    ? t('shared.actions.retry')
                    : t('settings.subscriptionUpdates.copyHwid')
                }
                disabled={!hwid && !error}
                sx={{
                  width: 28,
                  height: 28,
                  border: '0 !important',
                  background: 'transparent !important',
                }}
                onClick={async () => {
                  try {
                    if (error) {
                      await mutate()
                      return
                    }
                    await writeText(hwid!)
                    showNotice.success(
                      'shared.feedback.notifications.copySuccess',
                    )
                  } catch (cause) {
                    showNotice.error(cause)
                  }
                }}
              >
                <StudioIcon
                  name={error ? 'restore' : 'clipboard'}
                  style={{ width: 15, height: 15 }}
                />
              </IconButton>
            </span>
          </Tooltip>
        </span>
      }
      actions={
        <TooltipIcon
          title={t('settings.sections.system.tooltips.subscriptionHwid')}
        />
      }
    >
      <GuardState
        value={verge?.abysse_hwid ?? true}
        valueProps="checked"
        onFormat={(_, checked: boolean) => checked}
        onGuard={(enabled) => patchVerge({ abysse_hwid: enabled })}
        onCatch={showNotice.error}
      >
        <Switch
          disabled={!verge}
          edge="end"
          slotProps={{ input: { 'aria-label': label } }}
        />
      </GuardState>
    </SettingItem>
  )
}
