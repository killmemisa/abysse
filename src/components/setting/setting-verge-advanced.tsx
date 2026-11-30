import { useCallback, useRef } from 'react'
import { useTranslation } from 'react-i18next'

import { StudioIcon } from '@/components/abysse/studio-icon'
import { DialogRef, TooltipIcon } from '@/components/base'
import {
  exitApp,
  exportDiagnosticInfo,
  openAppDir,
  openCoreDir,
  openDevTools,
  openLogsDir,
} from '@/services/cmds'
import { mutate } from '@/services/mutate'
import { showNotice } from '@/services/notice-service'

import { BackupViewer } from './mods/backup-viewer'
import { ConfigViewer } from './mods/config-viewer'
import { LiteModeViewer } from './mods/lite-mode-viewer'
import { SettingItem, SettingList } from './mods/setting-comp'

// Only development and Alpha builds enable the `devtools` Cargo feature.
const DEVTOOLS_AVAILABLE =
  import.meta.env.DEV || import.meta.env.VITE_ABYSSE_ALPHA === 'true'

const SettingVergeAdvanced = () => {
  const { t } = useTranslation()

  const configRef = useRef<DialogRef>(null)
  const backupRef = useRef<DialogRef>(null)
  const liteModeRef = useRef<DialogRef>(null)

  const onExportDiagnosticInfo = useCallback(async () => {
    await mutate(() => exportDiagnosticInfo(), {
      id: 'export-diagnostic-info',
      errorNotice: false,
    })
    showNotice.success('shared.feedback.notifications.common.copySuccess', 1000)
  }, [])

  return (
    <>
      <ConfigViewer ref={configRef} />
      <BackupViewer ref={backupRef} />
      <LiteModeViewer ref={liteModeRef} />
      <SettingList title={t('settings.orbita.groups.backup')}>
        <SettingItem
          onClick={() => backupRef.current?.open()}
          label={t('settings.components.verge.advanced.fields.backupSetting')}
          secondary={t('settings.components.verge.advanced.tooltips.backupInfo')}
        />
      </SettingList>
      <SettingList title={t('settings.orbita.groups.files')}>
        <SettingItem
          onClick={() => configRef.current?.open()}
          label={t('settings.components.verge.advanced.fields.runtimeConfig')}
        />
        <SettingItem
          onClick={openAppDir}
          label={t('settings.components.verge.advanced.fields.openConfDir')}
          secondary={t(
            'settings.components.verge.advanced.tooltips.openConfDir',
          )}
        />
        <SettingItem
          onClick={openCoreDir}
          label={t('settings.components.verge.advanced.fields.openCoreDir')}
        />
        <SettingItem
          onClick={openLogsDir}
          label={t('settings.components.verge.advanced.fields.openLogsDir')}
        />
        <SettingItem
          label={t(
            'settings.components.verge.advanced.fields.exportDiagnostics',
          )}
          extra={
            <TooltipIcon
              onClick={onExportDiagnosticInfo}
            >
              <StudioIcon name="copy" />
            </TooltipIcon>
          }
        />
        {DEVTOOLS_AVAILABLE && (
          <SettingItem
            onClick={() => {
              void mutate(() => openDevTools(), {
                id: 'open-devtools',
                errorNotice: false,
              }).catch(() => {})
            }}
            label={t('settings.components.verge.advanced.fields.openDevTools')}
          />
        )}
      </SettingList>
      <SettingList>
        <SettingItem
          label={t(
            'settings.components.verge.advanced.fields.liteModeSettings',
          )}
          secondary={t('settings.components.verge.advanced.tooltips.liteMode')}
          onClick={() => liteModeRef.current?.open()}
        />
        <SettingItem
          onClick={() => {
            void mutate(() => exitApp(), {
              id: 'exit-app',
              errorNotice: false,
            }).catch(() => {})
          }}
          label={t('settings.components.verge.advanced.fields.exit')}
        />
      </SettingList>
    </>
  )
}

export default SettingVergeAdvanced
