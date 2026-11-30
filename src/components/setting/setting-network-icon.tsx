import { useTranslation } from 'react-i18next'
import useSWR from 'swr'

import { Switch, TooltipIcon } from '@/components/base'
import { useVerge } from '@/hooks/use-verge'
import { getNetworkIconStatus } from '@/services/cmds'
import { showNotice } from '@/services/notice-service'
import type { TranslationKey } from '@/types/generated/i18n-keys'
import getSystem from '@/utils/get-system'

import { GuardState } from './mods/guard-state'
import { SettingItem } from './mods/setting-comp'

const windows = getSystem() === 'windows'
const messages: Record<string, TranslationKey> = {
  disabled: 'settings.sections.networkIcon.states.disabled',
  waiting_tun: 'settings.sections.networkIcon.states.waitingTun',
  active: 'settings.sections.networkIcon.states.active',
  waiting_icon: 'settings.sections.networkIcon.states.waitingIcon',
  ethernet: 'settings.sections.networkIcon.states.ethernet',
  ambiguous: 'settings.sections.networkIcon.states.ambiguous',
  offline: 'settings.sections.networkIcon.states.offline',
  unknown: 'settings.sections.networkIcon.states.unknown',
  signal_unavailable: 'settings.sections.networkIcon.states.signalUnavailable',
  waiting_explorer: 'settings.sections.networkIcon.states.waitingExplorer',
  layout_unsupported: 'settings.sections.networkIcon.states.layoutUnsupported',
  unsupported_windows:
    'settings.sections.networkIcon.states.unsupportedWindows',
  attach_failed: 'settings.sections.networkIcon.states.attachFailed',
  module_error: 'settings.sections.networkIcon.states.moduleError',
  helper_stopped: 'settings.sections.networkIcon.states.helperStopped',
  module_missing: 'settings.sections.networkIcon.states.moduleMissing',
  already_running: 'settings.sections.networkIcon.states.alreadyRunning',
}

export function SettingNetworkIcon() {
  const { t } = useTranslation()
  const { verge, patchVerge } = useVerge()
  const enabled = verge?.abysse_physical_network_icon ?? false
  const { data, error, mutate } = useSWR(
    windows ? 'abysse-network-icon-status' : null,
    getNetworkIconStatus,
    { refreshInterval: enabled ? 2000 : 0, shouldRetryOnError: false },
  )
  const state = data?.state
  // macOS and Linux have no Windows taskbar: the setting is not offered there at all.
  if (!windows || (!state && !error)) return null
  // Windows 10 has no such taskbar either; it sees the setting, which cannot be turned on there.
  const windows10 = state === 'unsupported'

  // Turned off, the line says what the setting does; a failed attempt leaves its reason there.
  const description = t(
    windows10
      ? 'settings.sections.networkIcon.windows11Only'
      : error || !state
        ? 'settings.sections.networkIcon.statusFailed'
        : enabled && state === 'disabled'
          ? 'settings.sections.networkIcon.checking'
          : (messages[state] ??
            'settings.sections.networkIcon.states.moduleUnavailable'),
  )
  return (
    <SettingItem
      label={
        <>
          {t('settings.sections.networkIcon.label')}
          {!windows10 && (
            <span className="chip">
              {t('settings.sections.networkIcon.windows11Mark')}
            </span>
          )}
        </>
      }
      secondary={description}
      actions={
        <TooltipIcon title={t('settings.sections.networkIcon.tooltip')} />
      }
    >
      <GuardState
        value={enabled && !windows10}
        valueProps="checked"
        onFormat={(_, checked: boolean) => checked}
        onGuard={async (checked) => {
          try {
            await patchVerge({ abysse_physical_network_icon: checked })
          } finally {
            void mutate()
          }
        }}
        onCatch={() =>
          showNotice.error('settings.sections.networkIcon.switchFailed')
        }
      >
        <Switch
          disabled={!verge || windows10}
          edge="end"
          slotProps={{
            input: { 'aria-label': t('settings.sections.networkIcon.label') },
          }}
        />
      </GuardState>
    </SettingItem>
  )
}
