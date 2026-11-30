import { MenuItem, Select, TextField, Typography } from '@mui/material'
import { useLockFn } from 'ahooks'
import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { type LogLevel } from 'tauri-plugin-mihomo-api'

import { StudioIcon } from '@/components/abysse/studio-icon'
import { DialogRef, Switch, TooltipIcon } from '@/components/base'
import { useClash } from '@/hooks/use-clash'
import { useClashLog } from '@/hooks/use-clash-log'
import { useDisplayedMixedPort } from '@/hooks/use-displayed-mixed-port'
import { useProfiles } from '@/hooks/use-profiles'
import { useVerge } from '@/hooks/use-verge'
import { setDnsOverride } from '@/services/cmds'
import { mutate } from '@/services/mutate'
import { showNotice } from '@/services/notice-service'

import { ClashCoreViewer } from './mods/clash-core-viewer'
import { ClashPortViewer } from './mods/clash-port-viewer'
import { ControllerViewer } from './mods/controller-viewer'
import { DnsViewer } from './mods/dns-viewer'
import { HeaderConfiguration } from './mods/external-controller-cors'
import { GuardState } from './mods/guard-state'
import { NetworkInterfaceViewer } from './mods/network-interface-viewer'
import { SettingItem, SettingList } from './mods/setting-comp'
import { SettingDialog } from './mods/setting-dialog'
import { TunnelsViewer } from './mods/tunnels-viewer'
import { WebUIViewer } from './mods/web-ui-viewer'

interface Props {
  onError: (err: Error) => void
  part: 'network' | 'core'
}

const SettingClash = ({ onError, part }: Props) => {
  const { t } = useTranslation()

  const { clash, version, mutateClash, patchClash } = useClash()
  const { verge, mutateVerge, patchVerge } = useVerge()
  const { current: currentProfile } = useProfiles()
  const dnsEnabled = currentProfile
    ? (verge?.profile_dns_settings?.[currentProfile.uid!]?.enabled ??
      verge?.enable_dns_settings ??
      false)
    : false
  const displayedMixedPort = useDisplayedMixedPort()
  const [, setClashLog] = useClashLog()

  const { ipv6, 'allow-lan': allowLan, 'log-level': logLevel } = clash ?? {}

  const [dnsConfirmation, setDnsConfirmation] = useState<{
    profileUid: string
    source: string
  } | null>(null)
  const [dnsUpdating, setDnsUpdating] = useState(false)

  const webRef = useRef<DialogRef>(null)
  const portRef = useRef<DialogRef>(null)
  const ctrlRef = useRef<DialogRef>(null)
  const coreRef = useRef<DialogRef>(null)
  const networkRef = useRef<DialogRef>(null)
  const dnsRef = useRef<DialogRef>(null)
  const corsRef = useRef<DialogRef>(null)
  const tunnelRef = useRef<DialogRef>(null)

  const onSwitchFormat = (_e: any, value: boolean) => value
  const onChangeData = (patch: Partial<IConfigData>) => {
    mutateClash((old) => ({ ...old!, ...patch }), false)
  }

  const handleDnsToggle = useLockFn(
    async (
      enable: boolean,
      confirmation?: string,
      profileUid = currentProfile?.uid,
    ) => {
      if (!profileUid) return
      setDnsUpdating(true)
      try {
        const result = await mutate(
          () => setDnsOverride(profileUid, enable, confirmation),
          {
            id: 'set-dns-override',
            errorNotice: false,
          },
        )
        if (!result.ok) return
        const outcome = result.value
        if (outcome.status === 'confirmation_required') {
          setDnsConfirmation({ profileUid, source: outcome.source })
        } else {
          setDnsConfirmation(null)
        }
        mutateVerge()
        mutateClash()
      } catch (err: any) {
        showNotice.error(err)
      } finally {
        setDnsUpdating(false)
      }
    },
  )

  const closeDnsConfirmation = () => {
    if (!dnsUpdating) setDnsConfirmation(null)
  }

  return (
    <SettingList
      title={t(
        part === 'network'
          ? 'settings.orbita.groups.lan'
          : 'settings.orbita.groups.core',
      )}
    >
      <WebUIViewer ref={webRef} />
      <ClashPortViewer ref={portRef} />
      <ControllerViewer ref={ctrlRef} />
      <ClashCoreViewer ref={coreRef} />
      <NetworkInterfaceViewer ref={networkRef} />
      <DnsViewer ref={dnsRef} />
      <SettingDialog
        className="is-compact"
        open={dnsConfirmation !== null}
        title={t('settings.modals.dns.protection.title')}
        okBtn={t('settings.modals.dns.protection.enableAnyway')}
        cancelBtn={t('settings.modals.dns.protection.keepDisabled')}
        contentSx={{ width: { xs: 320, sm: 420 } }}
        loading={dnsUpdating}
        disableCancel={dnsUpdating}
        onCancel={closeDnsConfirmation}
        onClose={closeDnsConfirmation}
        onOk={() => {
          if (dnsConfirmation)
            void handleDnsToggle(
              true,
              dnsConfirmation.source,
              dnsConfirmation.profileUid,
            )
        }}
      >
        <Typography variant="body2">
          {t('settings.modals.dns.protection.message')}
        </Typography>
      </SettingDialog>
      <HeaderConfiguration ref={corsRef} />
      <TunnelsViewer ref={tunnelRef} />
      {part === 'network' && (
        <SettingItem label={t('settings.sections.clash.form.fields.portConfig')}>
          <TextField
            autoComplete="new-password"
            disabled={false}
            size="small"
            value={displayedMixedPort}
            sx={{ width: 220, input: { py: '7.5px', cursor: 'pointer' } }}
            onClick={(e) => {
              portRef.current?.open()
              ;(e.target as HTMLElement).blur()
            }}
          />
        </SettingItem>
      )}
      {part === 'network' && (
        <SettingItem
          label={t('settings.sections.clash.form.fields.allowLan')}
          extra={
            <TooltipIcon
              title={t('settings.sections.clash.form.tooltips.networkInterface')}
              color={'inherit'}
              onClick={() => {
                networkRef.current?.open()
              }}
            >
              <StudioIcon name="network" />
            </TooltipIcon>
          }
        >
          <GuardState
            value={allowLan ?? false}
            valueProps="checked"
            onCatch={onError}
            onFormat={onSwitchFormat}
            onChange={(e) => onChangeData({ 'allow-lan': e })}
            onGuard={(e) => patchClash({ 'allow-lan': e })}
          >
            <Switch edge="end" />
          </GuardState>
        </SettingItem>
      )}
      {part === 'network' && (
        <SettingItem label={t('settings.sections.clash.form.fields.ipv6')}>
          <GuardState
            value={ipv6 ?? false}
            valueProps="checked"
            onCatch={onError}
            onFormat={onSwitchFormat}
            onChange={(e) => onChangeData({ ipv6: e })}
            onGuard={(e) => patchClash({ ipv6: e })}
          >
            <Switch edge="end" />
          </GuardState>
        </SettingItem>
      )}
      {part === 'network' && (
        <SettingItem
          label={t('settings.sections.clash.form.fields.realityMlkem')}
          secondary={t('settings.sections.clash.form.tooltips.realityMlkem')}
        >
          <GuardState
            value={verge?.abysse_reality_mlkem ?? true}
            valueProps="checked"
            onCatch={onError}
            onFormat={onSwitchFormat}
            onChange={(e) =>
              mutateVerge({ ...verge, abysse_reality_mlkem: e }, false)
            }
            onGuard={(e) => patchVerge({ abysse_reality_mlkem: e })}
          >
            <Switch edge="end" />
          </GuardState>
        </SettingItem>
      )}
      {part === 'network' && (
        <SettingItem
          label={t('settings.sections.clash.form.fields.tunnels.title')}
          onClick={() => tunnelRef.current?.open()}
        />
      )}
      {part === 'network' && (
        <SettingItem
          label={t('settings.sections.clash.form.fields.dnsOverwrite')}
          extra={
            <>
              <TooltipIcon
                title={t('settings.sections.clash.form.fields.dnsOverwrite')}
                onClick={() => dnsRef.current?.open()}
              >
                <StudioIcon name="settings" />
              </TooltipIcon>
              <TooltipIcon
                title={t('settings.modals.dns.dialog.profileScope')}
              />
            </>
          }
        >
          <Switch
            edge="end"
            checked={dnsEnabled}
            disabled={!currentProfile || dnsUpdating || dnsConfirmation !== null}
            onChange={(_, checked) => handleDnsToggle(checked)}
          />
        </SettingItem>
      )}
      {part === 'core' && (
        <SettingItem
          label={t('settings.sections.clash.form.fields.logLevel')}
          extra={
            <TooltipIcon
              title={t('settings.sections.clash.form.tooltips.logLevel')}
            />
          }
        >
          <GuardState
            value={logLevel === 'warn' ? 'warning' : (logLevel ?? 'info')}
            onCatch={onError}
            onFormat={(e: any) => e.target.value}
            onChange={(e) => onChangeData({ 'log-level': e })}
            onGuard={(e) => {
              setClashLog((pre) => ({
                ...pre!,
                logLevel: e.toUpperCase() as LogLevel,
              }))
              return patchClash({ 'log-level': e })
            }}
          >
            <Select size="small" sx={{ width: 220 }}>
              <MenuItem value="debug">
                {t('settings.sections.clash.form.options.logLevel.debug')}
              </MenuItem>
              <MenuItem value="info">
                {t('settings.sections.clash.form.options.logLevel.info')}
              </MenuItem>
              <MenuItem value="warning">
                {t('settings.sections.clash.form.options.logLevel.warning')}
              </MenuItem>
              <MenuItem value="error">
                {t('settings.sections.clash.form.options.logLevel.error')}
              </MenuItem>
              <MenuItem value="silent">
                {t('settings.sections.clash.form.options.logLevel.silent')}
              </MenuItem>
            </Select>
          </GuardState>
        </SettingItem>
      )}
      {part === 'core' && (
        <SettingItem
          label={t('settings.sections.clash.form.fields.external')}
          extra={
            <TooltipIcon
              title={t('settings.sections.externalCors.tooltips.open')}
              onClick={(e) => {
                e.stopPropagation()
                corsRef.current?.open()
              }}
            >
              <StudioIcon name="settings" />
            </TooltipIcon>
          }
          onClick={() => {
            ctrlRef.current?.open()
          }}
        />
      )}
      {part === 'core' && (
        <SettingItem
          onClick={() => webRef.current?.open()}
          label={t('settings.sections.clash.form.fields.webUI')}
        />
      )}
      {part === 'core' && (
        <SettingItem
          label={t('settings.sections.clash.form.fields.clashCore')}
          extra={
            <TooltipIcon
              title={t('settings.sections.clash.form.fields.clashCore')}
              onClick={() => coreRef.current?.open()}
            >
              <StudioIcon name="settings" />
            </TooltipIcon>
          }
        >
          <Typography sx={{ py: '7px', pr: 1 }}>{version}</Typography>
        </SettingItem>
      )}
    </SettingList>
  )
}

export default SettingClash
