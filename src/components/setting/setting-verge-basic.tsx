import { MenuItem, Select } from '@mui/material'
import { open } from '@tauri-apps/plugin-dialog'
import { useCallback, useRef } from 'react'
import { useTranslation } from 'react-i18next'

import { AppearanceSettings } from '@/components/abysse/appearance-settings'
import { DialogRef } from '@/components/base'
import { OrbitaIcon } from '@/components/profile/orbita-icon'
import { useSimpleMode } from '@/hooks/use-simple-mode'
import { useVerge } from '@/hooks/use-verge'
import { navigationItems } from '@/pages/_navigation-meta'
import { copyClashEnv } from '@/services/cmds'
import { supportedLanguages } from '@/services/i18n'
import { mutate } from '@/services/mutate'
import { showNotice } from '@/services/notice-service'
import getSystem from '@/utils/get-system'

import { BackupViewer } from './mods/backup-viewer'
import { ConfigViewer } from './mods/config-viewer'
import { GuardState } from './mods/guard-state'
import { HotkeyViewer } from './mods/hotkey-viewer'
import { LayoutViewer } from './mods/layout-viewer'
import { MiscViewer } from './mods/misc-viewer'
import { SettingItem, SettingList } from './mods/setting-comp'

interface Props {
  onError?: (err: Error) => void
  part: 'general' | 'language' | 'look' | 'tools'
}

const OS = getSystem()

const languageOptions = supportedLanguages.map((code) => {
  const labels: { [key: string]: string } = {
    en: 'English',
    ru: 'Русский',
    zh: '简体中文',
    zhtw: '繁體中文',
  }
  const label = labels[code] || code
  return { code, label }
})

const SettingVergeBasic = ({ onError, part }: Props) => {
  const { t } = useTranslation()

  const { verge, patchVerge, mutateVerge } = useVerge()
  const simple = useSimpleMode()
  const { language, tray_event, env_type, startup_script, start_page } =
    verge ?? {}
  const configRef = useRef<DialogRef>(null)
  const hotkeyRef = useRef<DialogRef>(null)
  const miscRef = useRef<DialogRef>(null)
  const layoutRef = useRef<DialogRef>(null)
  const backupRef = useRef<DialogRef>(null)

  const onChangeData = (patch: any) => {
    mutateVerge({ ...verge, ...patch }, false)
  }

  const setScript = (value: string) => {
    onChangeData({ startup_script: value })
    patchVerge({ startup_script: value }).catch((error) => onError?.(error))
  }
  const chooseScript = async () => {
    const selected = await open({
      directory: false,
      multiple: false,
      filters: [{ name: 'Shell Script', extensions: ['sh', 'bat', 'ps1'] }],
    })
    if (selected) setScript(`${selected}`)
  }

  const onCopyClashEnv = useCallback(async () => {
    try {
      await mutate(copyClashEnv, {
        id: 'copy-clash-env',
        errorNotice: false,
        onFulfilled: () =>
          showNotice.success(
            'shared.feedback.notifications.common.copySuccess',
            1000,
          ),
      })
    } catch (error) {
      // Under TUN the closed local port is the intended state, not a failure.
      if ((error as { code?: unknown } | null)?.code === 'LOCAL_PORT_CLOSED')
        showNotice.info('settings.localPort.terminalClosed')
      else showNotice.error(error)
    }
  }, [])

  const rows = (
      <>
        <ConfigViewer ref={configRef} />
        <HotkeyViewer ref={hotkeyRef} />
        <MiscViewer ref={miscRef} />
        <LayoutViewer ref={layoutRef} />
        <BackupViewer ref={backupRef} />
        {part === 'general' && OS !== 'linux' && (
          <SettingItem
            label={t('settings.components.verge.basic.fields.trayClickEvent')}
          >
            <GuardState
              value={tray_event ?? 'main_window'}
              onCatch={onError}
              onFormat={(e: any) => e.target.value}
              onChange={(e) => onChangeData({ tray_event: e })}
              onGuard={(e) => patchVerge({ tray_event: e })}
            >
              <Select size="small" sx={{ width: 220 }}>
                <MenuItem value="main_window">
                  {t(
                    'settings.components.verge.basic.trayOptions.showMainWindow',
                  )}
                </MenuItem>
                <MenuItem value="tray_menu">
                  {t(
                    'settings.components.verge.basic.trayOptions.showTrayMenu',
                  )}
                </MenuItem>
                <MenuItem value="system_proxy">
                  {t('settings.sections.system.toggles.systemProxy')}
                </MenuItem>
                <MenuItem value="tun_mode">
                  {t('settings.sections.system.toggles.tunMode')}
                </MenuItem>
                <MenuItem value="disable">
                  {t('settings.components.verge.basic.trayOptions.disable')}
                </MenuItem>
              </Select>
            </GuardState>
          </SettingItem>
        )}
        {part === 'language' && (
          <SettingItem
            label={t('settings.components.verge.basic.fields.language')}
          >
            <GuardState
              value={language ?? 'en'}
              onCatch={onError}
              onFormat={(e: any) => e.target.value}
              onChange={(e) => onChangeData({ language: e })}
              onGuard={(e) => patchVerge({ language: e })}
            >
              <Select size="small" sx={{ width: 220 }}>
                {languageOptions.map(({ code, label }) => (
                  <MenuItem key={code} value={code}>
                    {label}
                  </MenuItem>
                ))}
              </Select>
            </GuardState>
          </SettingItem>
        )}
        {part === 'look' && (
          <SettingItem
            label={t('settings.components.verge.basic.fields.startPage')}
          >
            <GuardState
              value={start_page === '/diagnostics' ? '/' : (start_page ?? '/')}
              onCatch={onError}
              onFormat={(e: any) => e.target.value}
              onChange={(e) => onChangeData({ start_page: e })}
              onGuard={(e) => patchVerge({ start_page: e })}
            >
              <Select size="small" sx={{ width: 220 }}>
                {Object.values(navigationItems)
                  .filter((page) => page.path !== '/diagnostics')
                  .map((page) => {
                    return (
                      <MenuItem key={page.path} value={page.path}>
                        {t(page.label)}
                      </MenuItem>
                    )
                  })}
              </Select>
            </GuardState>
          </SettingItem>
        )}
        {part === 'look' && (
          <SettingItem
            onClick={() => layoutRef.current?.open()}
            label={t('settings.components.verge.basic.fields.layoutSetting')}
          />
        )}
        {part === 'look' && (
          <SettingItem
            onClick={() => hotkeyRef.current?.open()}
            label={t('settings.components.verge.basic.fields.hotkeySetting')}
          />
        )}
        {part === 'tools' && (
          <SettingItem
            label={t('settings.components.verge.basic.fields.copyEnvType')}
            secondary={t(
              'settings.components.verge.basic.fields.copyEnvTypeHint',
            )}
            actions={
              <GuardState
                value={env_type ?? (OS === 'windows' ? 'powershell' : 'bash')}
                onCatch={onError}
                onFormat={(e: any) => e.target.value}
                onChange={(e) => onChangeData({ env_type: e })}
                onGuard={(e) => patchVerge({ env_type: e })}
              >
                <Select
                  size="small"
                  inputProps={{
                    'aria-label': t(
                      'settings.components.verge.basic.fields.copyEnvType',
                    ),
                  }}
                >
                  <MenuItem value="bash">Bash</MenuItem>
                  <MenuItem value="fish">Fish</MenuItem>
                  <MenuItem value="nushell">Nushell</MenuItem>
                  <MenuItem value="cmd">CMD</MenuItem>
                  <MenuItem value="powershell">PowerShell</MenuItem>
                </Select>
              </GuardState>
            }
          >
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => void onCopyClashEnv()}
            >
              <OrbitaIcon name="copy" />
              {t('settings.components.verge.basic.actions.copy')}
            </button>
          </SettingItem>
        )}
        {part === 'tools' && (
          <SettingItem
            label={t('settings.components.verge.basic.fields.startupScript')}
            secondary={
              <>
                {t('settings.components.verge.basic.fields.startupScriptHint')}
                {startup_script && (
                  <span className="srow-path">{startup_script}</span>
                )}
              </>
            }
          >
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => void chooseScript()}
            >
              <OrbitaIcon name="file" />
              {startup_script
                ? t('settings.components.verge.basic.actions.change')
                : t('settings.components.verge.basic.actions.chooseFile')}
            </button>
            {startup_script && (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setScript('')}
              >
                <OrbitaIcon name="close" />
                {t('settings.components.verge.basic.actions.remove')}
              </button>
            )}
          </SettingItem>
        )}
        {part === 'tools' && (
          <SettingItem
            onClick={() => miscRef.current?.open()}
            label={t('settings.components.verge.basic.fields.misc')}
          />
        )}
      </>
  )
  return part === 'look' ? (
    <>
      <AppearanceSettings />
      {!simple && (
        <SettingList title={t('settings.orbita.groups.window')}>{rows}</SettingList>
      )}
    </>
  ) : (
    rows
  )
}

export default SettingVergeBasic
