import { useTranslation } from 'react-i18next'

import { Switch } from '@/components/base'
import { serverAdvancedChoice } from '@/hooks/use-server-advanced'
import { useVerge } from '@/hooks/use-verge'

import { GuardState } from './mods/guard-state'
import { SettingItem } from './mods/setting-comp'

export function SettingServerAdvanced({
  onError,
}: {
  onError?: (err: Error) => void
}) {
  const { t } = useTranslation()
  const { verge, mutateVerge, patchVerge } = useVerge()
  const label = t('settings.orbita.serverAdvanced.title')
  return (
    <SettingItem
      label={label}
      secondary={t('settings.orbita.serverAdvanced.hint')}
    >
      <GuardState
        value={serverAdvancedChoice(verge)}
        valueProps="checked"
        onCatch={onError}
        onFormat={(_, checked: boolean) => checked}
        onChange={(enabled) =>
          mutateVerge({ ...verge, abysse_server_advanced: enabled }, false)
        }
        onGuard={(enabled) => patchVerge({ abysse_server_advanced: enabled })}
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
