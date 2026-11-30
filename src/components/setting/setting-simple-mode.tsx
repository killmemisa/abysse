import { useTranslation } from 'react-i18next'

import { Switch } from '@/components/base'
import { useVerge } from '@/hooks/use-verge'

import { GuardState } from './mods/guard-state'
import { SettingItem } from './mods/setting-comp'

export function SettingSimpleMode({
  onError,
}: {
  onError?: (err: Error) => void
}) {
  const { t } = useTranslation()
  const { verge, mutateVerge, patchVerge } = useVerge()
  const label = t('settings.orbita.simpleMode.title')
  return (
    <SettingItem label={label} secondary={t('settings.orbita.simpleMode.hint')}>
      <GuardState
        value={verge?.abysse_simple_mode ?? false}
        valueProps="checked"
        onCatch={onError}
        onFormat={(_, checked: boolean) => checked}
        onChange={(enabled) =>
          mutateVerge({ ...verge, abysse_simple_mode: enabled }, false)
        }
        onGuard={(enabled) => patchVerge({ abysse_simple_mode: enabled })}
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
