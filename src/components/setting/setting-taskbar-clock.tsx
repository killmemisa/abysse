import { MenuItem, Select } from '@mui/material'
import { useTranslation } from 'react-i18next'
import useSWR from 'swr'

import { Switch, TooltipIcon } from '@/components/base'
import { useVerge } from '@/hooks/use-verge'
import { getNetworkIconStatus, getTaskbarTimeZones } from '@/services/cmds'
import { showNotice } from '@/services/notice-service'
import type { TranslationKey } from '@/types/generated/i18n-keys'
import getSystem from '@/utils/get-system'

import { GuardState } from './mods/guard-state'
import { SettingItem } from './mods/setting-comp'

const windows = getSystem() === 'windows'
const messages: Record<string, TranslationKey> = {
  disabled: 'settings.sections.taskbarClock.states.disabled',
  waiting_explorer: 'settings.sections.networkIcon.states.waitingExplorer',
  waiting_clock: 'settings.sections.taskbarClock.states.waitingClock',
  active: 'settings.sections.taskbarClock.states.active',
  layout_unsupported: 'settings.sections.taskbarClock.states.layoutUnsupported',
  format_unsupported: 'settings.sections.taskbarClock.states.formatUnsupported',
  zone_unknown: 'settings.sections.taskbarClock.states.zoneUnknown',
  attach_failed: 'settings.sections.taskbarClock.states.attachFailed',
  unsupported_windows:
    'settings.sections.networkIcon.states.unsupportedWindows',
  module_error: 'settings.sections.networkIcon.states.moduleError',
  helper_stopped: 'settings.sections.networkIcon.states.helperStopped',
  module_missing: 'settings.sections.networkIcon.states.moduleMissing',
  already_running: 'settings.sections.networkIcon.states.alreadyRunning',
}

export function SettingTaskbarClock() {
  const { t } = useTranslation()
  const { verge, patchVerge } = useVerge()
  const enabled = verge?.abysse_taskbar_clock ?? false
  const zone = verge?.abysse_taskbar_clock_zone ?? ''
  const status = useSWR(
    windows ? 'abysse-network-icon-status' : null,
    getNetworkIconStatus,
    { refreshInterval: enabled ? 2000 : 0, shouldRetryOnError: false },
  )
  const state = status.data?.clock
  const zones = useSWR(
    windows && state !== 'unsupported' ? 'abysse-taskbar-time-zones' : null,
    getTaskbarTimeZones,
    { refreshInterval: 15_000 },
  )
  // macOS and Linux have no Windows taskbar: the setting is not offered there at all.
  if (!windows || (!state && !status.error)) return null
  // Windows 10 has no such taskbar either; it sees the setting, which cannot be turned on there.
  const windows10 = state === 'unsupported'

  const chosen = zones.data?.find((option) => option.id === zone)
  const description = t(
    windows10
      ? 'settings.sections.networkIcon.windows11Only'
      : status.error || !state
        ? 'settings.sections.networkIcon.statusFailed'
        : enabled && !zone
          ? 'settings.sections.taskbarClock.states.noZone'
          : enabled && state === 'disabled'
            ? 'settings.sections.networkIcon.checking'
            : (messages[state] ??
              'settings.sections.networkIcon.states.moduleUnavailable'),
  )
  const save = async (patch: Parameters<typeof patchVerge>[0]) => {
    try {
      await patchVerge(patch)
    } finally {
      void status.mutate()
    }
  }
  const failed = () =>
    showNotice.error('settings.sections.taskbarClock.switchFailed')
  return (
    <>
      <SettingItem
        label={
          <>
            {t('settings.sections.taskbarClock.label')}
            {!windows10 && (
              <span className="chip">
                {t('settings.sections.networkIcon.windows11Mark')}
              </span>
            )}
          </>
        }
        secondary={description}
        actions={
          <TooltipIcon title={t('settings.sections.taskbarClock.tooltip')} />
        }
      >
        <GuardState
          value={enabled && !windows10}
          valueProps="checked"
          onFormat={(_, checked: boolean) => checked}
          onGuard={(checked) => save({ abysse_taskbar_clock: checked })}
          onCatch={failed}
        >
          <Switch
            disabled={!verge || windows10}
            edge="end"
            slotProps={{
              input: {
                'aria-label': t('settings.sections.taskbarClock.label'),
              },
            }}
          />
        </GuardState>
      </SettingItem>
      {!windows10 && (
        <SettingItem
          label={t('settings.sections.taskbarClock.zone')}
          secondary={
            chosen?.now &&
            t('settings.sections.taskbarClock.preview', { time: chosen.now })
          }
        >
          <GuardState
            value={zone}
            onFormat={(event: { target: { value: string } }) =>
              event.target.value
            }
            onGuard={(value) => save({ abysse_taskbar_clock_zone: value })}
            onCatch={failed}
          >
            <Select
              size="small"
              displayEmpty
              disabled={!verge || !zones.data}
              sx={{ width: 300 }}
              inputProps={{
                'aria-label': t('settings.sections.taskbarClock.zone'),
              }}
              renderValue={(value: string) =>
                value
                  ? (zones.data?.find((option) => option.id === value)?.name ??
                    value)
                  : t('settings.sections.taskbarClock.zonePlaceholder')
              }
            >
              {(zones.data ?? []).map((option) => (
                <MenuItem key={option.id} value={option.id}>
                  {option.name}
                </MenuItem>
              ))}
            </Select>
          </GuardState>
        </SettingItem>
      )}
    </>
  )
}
