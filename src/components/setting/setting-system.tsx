import { MenuItem, Select } from '@mui/material'
import React from 'react'
import { useTranslation } from 'react-i18next'

import { StudioIcon } from '@/components/abysse/studio-icon'
import { Switch, TooltipIcon } from '@/components/base'
import { ProviderMark } from '@/components/shared/provider-mark'
import ProxyControlSwitches from '@/components/shared/proxy-control-switches'
import {
  providerMark,
  useProviderSettings,
} from '@/hooks/use-provider-settings'
import { useVerge } from '@/hooks/use-verge'

import { GuardState } from './mods/guard-state'
import { SettingList, SettingItem } from './mods/setting-comp'
import { SettingMode } from './setting-mode'

interface Props {
  onError?: (err: Error) => void
  /** "general" gives rows for the page's first group; "network" is a group of its own. */
  part: 'general' | 'network'
}

const SettingSystem = ({ onError, part }: Props) => {
  const { t } = useTranslation()

  const { verge, mutateVerge, patchVerge } = useVerge()

  const { enable_auto_launch, enable_silent_start } = verge ?? {}
  const { providerSettings, resetProviderSetting } = useProviderSettings()
  const mainSwitch = verge?.abysse_main_switch ?? 'tun_mode'

  const onSwitchFormat = (
    _e: React.ChangeEvent<HTMLInputElement>,
    value: boolean,
  ) => value
  const onChangeData = (patch: Partial<IVergeConfig>) => {
    mutateVerge({ ...verge, ...patch }, false)
  }

  if (part === 'network')
    return (
      <SettingList title={t('settings.orbita.groups.traffic')}>
        <ProxyControlSwitches
          settingsLayout
          label={t('settings.sections.system.toggles.tunMode')}
          onError={onError}
        />
        <ProxyControlSwitches
          settingsLayout
          label={t('settings.sections.system.toggles.systemProxy')}
          onError={onError}
        />
        <SettingItem
          label={
            <>
              {t('settings.orbita.mainSwitch.label')}
              <ProviderMark
                state={providerMark(
                  providerSettings,
                  (values) => values.main_switch,
                  mainSwitch,
                )}
                onReset={() => void resetProviderSetting('main_switch')}
              />
            </>
          }
          secondary={t('settings.orbita.mainSwitch.hint')}
        >
          <GuardState
            value={mainSwitch}
            onCatch={onError}
            onFormat={(e: any) => e.target.value}
            onChange={(e) => onChangeData({ abysse_main_switch: e })}
            onGuard={(e) => patchVerge({ abysse_main_switch: e })}
          >
            <Select size="small" data-field="main-switch">
              <MenuItem value="tun_mode">
                {t('settings.sections.system.toggles.tunMode')}
              </MenuItem>
              <MenuItem value="system_proxy">
                {t('settings.sections.system.toggles.systemProxy')}
              </MenuItem>
            </Select>
          </GuardState>
        </SettingItem>
        <SettingMode />
      </SettingList>
    )

  return (
    <>
      <SettingItem label={t('settings.sections.system.fields.autoLaunch')}>
        <GuardState
          value={enable_auto_launch ?? true}
          valueProps="checked"
          onCatch={onError}
          onFormat={onSwitchFormat}
          onChange={(e) => {
            onChangeData({ enable_auto_launch: e })
          }}
          onGuard={async (e) => {
            try {
              // 先触发UI更新立即看到反馈
              onChangeData({ enable_auto_launch: e })
              await patchVerge({ enable_auto_launch: e })
              return Promise.resolve()
            } catch (error) {
              // 如果出错，恢复原始状态
              onChangeData({ enable_auto_launch: !e })
              return Promise.reject(error)
            }
          }}
        >
          <Switch edge="end" />
        </GuardState>
      </SettingItem>

      <SettingItem
        label={t('settings.sections.system.fields.silentStart')}
        actions={
          <TooltipIcon
            title={t('settings.sections.system.tooltips.silentStart')}
          >
            <StudioIcon name="info" />
          </TooltipIcon>
        }
      >
        <GuardState
          value={enable_silent_start ?? false}
          valueProps="checked"
          onCatch={onError}
          onFormat={onSwitchFormat}
          onChange={(e) => onChangeData({ enable_silent_start: e })}
          onGuard={(e) => patchVerge({ enable_silent_start: e })}
        >
          <Switch edge="end" />
        </GuardState>
      </SettingItem>
    </>
  )
}

export default SettingSystem
