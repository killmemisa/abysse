import { useTranslation } from 'react-i18next'

import { Switch, TooltipIcon } from '@/components/base'
import { useVerge } from '@/hooks/use-verge'
import { showNotice } from '@/services/notice-service'

import { GuardState } from './mods/guard-state'
import { SettingItem } from './mods/setting-comp'

export function SettingLogProtection() {
  const { t } = useTranslation()
  const { verge, patchVerge } = useVerge()
  const label = t('settings.sections.system.fields.logProtection')
  return (
    <SettingItem
      label={label}
      actions={
        <TooltipIcon
          title={t('settings.sections.system.tooltips.logProtection')}
        />
      }
    >
      <GuardState
        value={verge?.abysse_log_protection ?? true}
        valueProps="checked"
        onFormat={(_, checked: boolean) => checked}
        onGuard={(enabled) => patchVerge({ abysse_log_protection: enabled })}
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
