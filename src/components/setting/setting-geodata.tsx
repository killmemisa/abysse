import { Box, MenuItem, Select } from '@mui/material'
import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Switch, TooltipIcon } from '@/components/base'
import { localeOf } from '@/components/orbita/countries'
import { OrbitaIcon } from '@/components/profile/orbita-icon'
import { useGeoDataUpdates } from '@/hooks/use-geodata-updates'
import { useVerge } from '@/hooks/use-verge'
import { showNotice } from '@/services/notice-service'
import { subscriptionIntervals as updateIntervals } from '@/utils/subscription-interval'

import { SettingItem, SettingList } from './mods/setting-comp'

export default function SettingGeoData() {
  const { t, i18n } = useTranslation()
  const { verge, patchVerge } = useVerge()
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)
  const enabled = verge?.abysse_geodata_auto_update ?? true
  const interval = verge?.abysse_geodata_interval_minutes ?? 1440
  const save = async (patch: Partial<IVergeConfig>) => {
    if (savingRef.current) return
    savingRef.current = true
    setSaving(true)
    try {
      await patchVerge(patch)
    } catch (error) {
      showNotice.error(error)
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }
  const { state, operation, error, updated, update, refresh } =
    useGeoDataUpdates()
  const updating = operation === 'update' || state?.busy === true
  const busy = operation !== null || updating
  const date = state?.lastSuccessAt ? new Date(state.lastSuccessAt) : null
  const lastUpdate =
    date && !Number.isNaN(date.getTime())
      ? new Intl.DateTimeFormat(localeOf(i18n.language), {
          dateStyle: 'medium',
          timeStyle: 'short',
        }).format(date)
      : t('settings.sections.geoData.unknown')
  const status = updating
    ? { tone: 'is-run', title: t('settings.sections.geoData.updating') }
    : error
      ? {
          tone: 'is-bad',
          title:
            error.operation === 'load'
              ? t('settings.sections.geoData.loadFailed')
              : t('settings.sections.geoData.updateFailed'),
          note: error.detail,
        }
      : updated
        ? {
            tone: 'is-ok',
            title: t('settings.sections.geoData.success'),
            note: lastUpdate,
          }
        : {
            tone: '',
            title: t('settings.sections.geoData.lastUpdate'),
            note:
              operation === 'load' && !state
                ? t('settings.sections.geoData.loading')
                : lastUpdate,
          }

  return (
    <Box sx={{ mt: 3 }}>
      <SettingList title={t('settings.sections.geoData.title')}>
        <SettingItem
          label={t('settings.sections.geoData.autoUpdate')}
          secondary={t('settings.sections.geoData.description')}
          actions={
            <TooltipIcon
              title={t('settings.sections.geoData.autoUpdateInfo')}
            />
          }
        >
          <Switch
            checked={enabled}
            disabled={!verge || saving}
            onChange={(_, checked) =>
              void save({ abysse_geodata_auto_update: checked })
            }
            slotProps={{
              input: {
                'aria-label': t('settings.sections.geoData.autoUpdate'),
              },
            }}
          />
        </SettingItem>
        <SettingItem
          label={t('settings.sections.geoData.interval')}
          actions={
            <TooltipIcon title={t('settings.sections.geoData.intervalInfo')} />
          }
        >
          <Select
            size="small"
            className="srow-control"
            value={interval}
            disabled={!verge || !enabled || saving}
            onChange={(event) =>
              void save({
                abysse_geodata_interval_minutes: Number(event.target.value),
              })
            }
            sx={{
              '& .MuiSelect-select': { pl: 1.25, pr: '26px !important' },
            }}
            inputProps={{
              'aria-label': t('settings.sections.geoData.intervalLabel'),
            }}
          >
            {updateIntervals.map((option) => (
              <MenuItem key={option.minutes} value={option.minutes}>
                {t(option.label)}
              </MenuItem>
            ))}
          </Select>
        </SettingItem>
        <div className="srow-set srow-status">
          <span className="srow-set-copy" role="status" aria-live="polite">
            <strong>
              <span className={`status-dot-sm ${status.tone}`} />
              {status.title}
            </strong>
            {status.note && (
              <small className={error ? 'core-detail' : undefined}>
                {status.note}
              </small>
            )}
            {updating && <span className="core-progress" aria-hidden="true" />}
          </span>
          <div className="row-actions">
            <TooltipIcon title={t('settings.sections.geoData.history')} />
            {error?.operation === 'load' && (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={busy}
                onClick={() => void refresh()}
              >
                <OrbitaIcon name="refresh" />
                {t('settings.sections.geoData.retry')}
              </button>
            )}
            <button
              type="button"
              className="btn btn-ok btn-sm srow-control"
              disabled={busy}
              onClick={() => void update()}
            >
              <OrbitaIcon name="down" />
              {t('settings.sections.geoData.update')}
            </button>
          </div>
        </div>
      </SettingList>
    </Box>
  )
}
