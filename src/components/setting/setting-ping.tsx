import {
  Alert,
  Box,
  Button,
  MenuItem,
  Popover,
  Select,
  Stack,
  TextField,
  Typography,
} from '@mui/material'
import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Switch, TooltipIcon } from '@/components/base'
import { useAbyssePing } from '@/hooks/use-abysse-ping'
import { useClash } from '@/hooks/use-clash'
import { useVerge } from '@/hooks/use-verge'
import { useAppRefreshers } from '@/providers/app-data-context'
import { ABYSSE_PING_URL, isStandardPingUrl } from '@/services/abysse-ping'
import delayManager from '@/services/delay'
import { isValidUrl } from '@/utils/network'

import { SettingItem, SettingList } from './mods/setting-comp'

const URLS = [
  { value: '', labelKey: 'settings.sections.serverCheck.defaultUrl' },
  { value: ABYSSE_PING_URL, label: 'Cloudflare · HTTPS 204' },
  {
    value: 'http://cp.cloudflare.com/generate_204',
    labelKey: 'settings.sections.serverCheck.cloudflareHttp',
  },
  {
    value: 'https://www.gstatic.com/generate_204',
    label: 'Google · HTTPS 204',
  },
] as const

export default function SettingPing() {
  const { t } = useTranslation()
  const { verge, patchVerge } = useVerge()
  const { clash, patchClash } = useClash()
  const { refreshAll } = useAppRefreshers()
  const ping = useAbyssePing()
  const enabled = verge?.abysse_ping ?? false
  const [saving, setSaving] = useState(false)
  const [infoAnchor, setInfoAnchor] = useState<HTMLElement | null>(null)
  const lockRef = useRef(false)
  const [error, setError] = useState('')
  const [custom, setCustom] = useState(false)
  const [draftUrl, setDraftUrl] = useState<string>()
  const [draftStatus, setDraftStatus] = useState<string>()
  const url = draftUrl ?? verge?.default_latency_test ?? ''
  const [timeout, setTimeout] = useState(
    String(verge?.default_latency_timeout || 10000),
  )
  const [interval, setInterval] = useState(
    String(verge?.auto_delay_detection_interval_minutes || 5),
  )
  const savedUrl = verge?.default_latency_test || ''
  const standardUrl = isStandardPingUrl(savedUrl)
  const savedStatus = verge?.abysse_ping_expected_status ?? 200
  const urlChoice =
    custom || !URLS.some(({ value }) => value === savedUrl)
      ? 'custom'
      : savedUrl
  const disabled = saving || ping.running || !verge

  const save = async (action: () => Promise<unknown>) => {
    if (lockRef.current) return
    lockRef.current = true
    setSaving(true)
    setError('')
    try {
      await action()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      lockRef.current = false
      setSaving(false)
    }
  }
  const saveNumber = (
    value: string,
    field:
      | 'default_latency_timeout'
      | 'auto_delay_detection_interval_minutes'
      | 'abysse_ping_expected_status',
    min: number,
    max: number,
  ) =>
    save(async () => {
      const number = Number(value)
      if (!Number.isInteger(number) || number < min || number > max)
        throw new Error(
          t('settings.sections.serverCheck.errors.integerRange', { min, max }),
        )
      await patchVerge({ [field]: number })
    })

  return (
    <Box sx={{ mt: 3 }}>
      <SettingList title={t('settings.sections.serverCheck.title')}>
        <SettingItem
          label="Abysse Ping"
          actions={
            <TooltipIcon
              title={t('settings.sections.serverCheck.about.button')}
              aria-expanded={!!infoAnchor}
              aria-haspopup="dialog"
              aria-controls={infoAnchor ? 'abysse-ping-info' : undefined}
              onClick={(event) => setInfoAnchor(event.currentTarget)}
            />
          }
        >
          <Switch
            checked={enabled}
            disabled={disabled}
            slotProps={{ input: { 'aria-label': 'Abysse Ping' } }}
            onChange={(_, checked) =>
              void save(async () => {
                if (delayManager.hasActiveChecks)
                  throw new Error(
                    t('settings.sections.serverCheck.errors.busy'),
                  )
                await patchVerge({ abysse_ping: checked })
                await refreshAll()
              })
            }
          />
        </SettingItem>
        <SettingItem
          label={t('settings.sections.serverCheck.measurement')}
          secondary={t('settings.sections.serverCheck.measurementHint')}
        >
          <Select
            size="small"
            value={clash?.['unified-delay'] === false ? 'http' : 'unified'}
            disabled={disabled || !clash}
            inputProps={{
              'aria-label': t('settings.sections.serverCheck.measurement'),
            }}
            sx={{ width: '100%' }}
            onChange={(event) =>
              void save(() =>
                patchClash({
                  'unified-delay': event.target.value === 'unified',
                }),
              )
            }
          >
            <MenuItem value="http">
              {t('settings.sections.serverCheck.standardHttp')}
            </MenuItem>
            <MenuItem value="unified">
              {t('settings.sections.serverCheck.unifiedDefault')}
            </MenuItem>
          </Select>
        </SettingItem>
        <SettingItem
          label={t('settings.sections.serverCheck.url')}
          secondary={
            enabled
              ? t('settings.sections.serverCheck.urlHintPing')
              : t('settings.sections.serverCheck.urlHintStandard')
          }
        >
          <Select
            size="small"
            value={urlChoice}
            displayEmpty
            disabled={disabled}
            inputProps={{
              'aria-label': t('settings.sections.serverCheck.url'),
            }}
            sx={{ width: 140 }}
            onChange={(event) => {
              if (event.target.value === 'custom') {
                setCustom(true)
                return
              }
              void save(async () => {
                await patchVerge({ default_latency_test: event.target.value })
                setCustom(false)
                setDraftUrl(undefined)
              })
            }}
          >
            {URLS.map((item) => (
              <MenuItem key={item.value} value={item.value}>
                {'labelKey' in item ? t(item.labelKey) : item.label}
              </MenuItem>
            ))}
            <MenuItem value="custom">
              {t('settings.sections.serverCheck.customUrl')}
            </MenuItem>
          </Select>
        </SettingItem>
        {urlChoice === 'custom' && (
          <Stack direction="row" spacing={1} sx={{ py: 1.5 }}>
            <TextField
              fullWidth
              size="small"
              label={t('settings.sections.serverCheck.customUrlLabel')}
              value={url}
              disabled={disabled}
              onChange={(event) => setDraftUrl(event.target.value)}
              placeholder="https://example.com/generate_204"
            />
            <Button
              disabled={disabled}
              onClick={() =>
                void save(async () => {
                  if (!isValidUrl(url.trim()))
                    throw new Error(
                      t('settings.sections.serverCheck.errors.invalidUrl'),
                    )
                  await patchVerge({ default_latency_test: url.trim() })
                })
              }
            >
              {t('shared.actions.save')}
            </Button>
          </Stack>
        )}
        {enabled && (
          <SettingItem
            label={t('settings.sections.serverCheck.expectedStatus')}
            secondary={
              standardUrl
                ? t('settings.sections.serverCheck.expectedStatusStandard')
                : t('settings.sections.serverCheck.expectedStatusCustom')
            }
          >
            <TextField
              size="small"
              type="number"
              value={standardUrl ? '204' : (draftStatus ?? String(savedStatus))}
              disabled={disabled || standardUrl}
              onChange={(event) => setDraftStatus(event.target.value)}
              onBlur={() => {
                if (!standardUrl && draftStatus !== undefined)
                  void saveNumber(
                    draftStatus,
                    'abysse_ping_expected_status',
                    200,
                    599,
                  )
              }}
              slotProps={{
                htmlInput: {
                  'aria-label': t(
                    'settings.sections.serverCheck.expectedStatus',
                  ),
                  min: 200,
                  max: 599,
                },
              }}
              sx={{ width: 140 }}
            />
          </SettingItem>
        )}
        <SettingItem
          label={t('settings.sections.serverCheck.timeout')}
          secondary={
            enabled
              ? t('settings.sections.serverCheck.timeoutPing')
              : t('settings.sections.serverCheck.timeoutStandard')
          }
        >
          <TextField
            size="small"
            type="number"
            value={enabled ? '8000' : timeout}
            disabled={disabled || enabled}
            onChange={(event) => setTimeout(event.target.value)}
            onBlur={() => {
              if (
                !enabled &&
                timeout !== String(verge?.default_latency_timeout || 10000)
              )
                void saveNumber(timeout, 'default_latency_timeout', 1000, 30000)
            }}
            slotProps={{
              htmlInput: {
                'aria-label': t('settings.sections.serverCheck.timeoutLabel'),
                min: 1000,
                max: 30000,
              },
            }}
            sx={{ width: 140 }}
          />
        </SettingItem>
        <SettingItem
          label={t('settings.sections.serverCheck.autoCheck')}
          secondary={
            enabled
              ? t('settings.sections.serverCheck.autoCheckPing')
              : t('settings.sections.serverCheck.autoCheckStandard')
          }
        >
          <Switch
            checked={!enabled && !!verge?.enable_auto_delay_detection}
            disabled={disabled || enabled}
            slotProps={{
              input: {
                'aria-label': t('settings.sections.serverCheck.autoCheck'),
              },
            }}
            onChange={(_, checked) =>
              void save(() =>
                patchVerge({ enable_auto_delay_detection: checked }),
              )
            }
          />
        </SettingItem>
        {!enabled && verge?.enable_auto_delay_detection && (
          <SettingItem
            label={t('settings.sections.serverCheck.autoCheckInterval')}
          >
            <TextField
              size="small"
              type="number"
              value={interval}
              disabled={disabled}
              onChange={(event) => setInterval(event.target.value)}
              onBlur={() => {
                if (
                  interval !==
                  String(verge?.auto_delay_detection_interval_minutes || 5)
                )
                  void saveNumber(
                    interval,
                    'auto_delay_detection_interval_minutes',
                    1,
                    1440,
                  )
              }}
              slotProps={{
                htmlInput: {
                  'aria-label': t(
                    'settings.sections.serverCheck.autoCheckIntervalLabel',
                  ),
                  min: 1,
                  max: 1440,
                },
              }}
              sx={{ width: 140 }}
            />
          </SettingItem>
        )}
        <SettingItem
          label={t('settings.sections.serverCheck.deep.title')}
          secondary={t('settings.sections.serverCheck.deep.hint')}
        >
          <Switch
            checked={!!verge?.abysse_deep_check}
            disabled={disabled}
            slotProps={{
              input: {
                'aria-label': t('settings.sections.serverCheck.deep.title'),
              },
            }}
            onChange={(_, checked) =>
              void save(() => patchVerge({ abysse_deep_check: checked }))
            }
          />
        </SettingItem>
      </SettingList>
      <Popover
        open={!!infoAnchor}
        anchorEl={infoAnchor}
        onClose={() => setInfoAnchor(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
        slotProps={{
          paper: {
            sx: { width: 360, maxWidth: 'calc(100vw - 32px)', p: 2, mt: 1 },
          },
        }}
      >
        <div
          id="abysse-ping-info"
          role="dialog"
          aria-labelledby="abysse-ping-info-title"
        >
          <Typography
            id="abysse-ping-info-title"
            sx={{ fontSize: 13, fontWeight: 600, mb: 1 }}
          >
            Abysse Ping
          </Typography>
          <Typography
            sx={{ fontSize: 12, lineHeight: 1.65, color: 'text.secondary' }}
          >
            {t('settings.sections.serverCheck.about.how')}
          </Typography>
          <Typography
            sx={{
              fontSize: 12,
              lineHeight: 1.65,
              color: 'text.secondary',
              mt: 1,
            }}
          >
            {t('settings.sections.serverCheck.about.schedule')}
          </Typography>
          <Typography
            sx={{
              fontSize: 12,
              lineHeight: 1.65,
              color: 'text.secondary',
              mt: 1,
            }}
          >
            {t('settings.sections.serverCheck.about.groups')}
          </Typography>
        </div>
      </Popover>
      {error && (
        <Alert severity="error" sx={{ mt: 1 }}>
          {error}
        </Alert>
      )}
    </Box>
  )
}
