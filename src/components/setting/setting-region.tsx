import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'

import { Switch } from '@/components/base'
import {
  AUTO_COUNTRY,
  countryName,
  countryOptions,
  localeOf,
} from '@/components/orbita/countries'
import { OrbitaSelect } from '@/components/orbita/orbita-select'
import { OrbitaIcon } from '@/components/profile/orbita-icon'
import { useGlobeOrigin } from '@/hooks/use-globe-origin'
import { useLocalRefresh } from '@/hooks/use-network-info'
import { useVerge } from '@/hooks/use-verge'
import {
  getWindowsRegionInfo,
  openWindowsSettings,
  type WindowsSettingsPage,
} from '@/services/cmds'
import { showNotice } from '@/services/notice-service'
import { useQuery } from '@/services/query-client'

import { GuardState } from './mods/guard-state'
import { SettingItem } from './mods/setting-comp'
import { SettingNetworkIcon } from './setting-network-icon'
import { SettingTaskbarClock } from './setting-taskbar-clock'

function languageName(tag: string | null | undefined, locale: string) {
  if (!tag) return '—'
  try {
    const name = new Intl.DisplayNames([locale], { type: 'language' }).of(tag)
    return name && name !== tag ? `${name} (${tag})` : tag
  } catch {
    return tag
  }
}

function offset(minutes: number) {
  const sign = minutes < 0 ? '−' : '+'
  const absolute = Math.abs(minutes)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `UTC${sign}${pad(Math.floor(absolute / 60))}:${pad(absolute % 60)}`
}

/**
 * The country the globe draws the user in, and what Windows uses now. Abysse
 * saves only its own choice; Windows' language, region and time zone are shown
 * and changed in Windows' own settings.
 */
export function SettingRegion() {
  const { t, i18n } = useTranslation()
  const { verge, patchVerge } = useVerge()
  const language = i18n.resolvedLanguage || 'en'
  const locale = localeOf(language)
  // Settings only read the kept address; asking it again is a button.
  const { origin, auto, local } = useGlobeOrigin(
    verge?.abysse_globe_country,
    language,
    false,
  )
  const { refresh, refreshing, failure } = useLocalRefresh(language)
  const options = useMemo(() => countryOptions(language), [language])
  const { data: windows } = useQuery({
    queryKey: ['windowsRegionInfo'],
    queryFn: getWindowsRegionInfo,
    // The user comes back from Windows' settings with new values.
    refetchOnWindowFocus: true,
    staleTime: 0,
  })

  const save = async (choice: string) => {
    try {
      await patchVerge({ abysse_globe_country: choice })
    } catch (error) {
      showNotice.error(error)
    }
  }
  const open = async (page: WindowsSettingsPage) => {
    try {
      await openWindowsSettings(page)
    } catch (error) {
      showNotice.error(error)
    }
  }

  const found = local.data?.info
  const place = found
    ? [
        ...new Set(
          [
            found.city,
            found.country ? countryName(found.country, language) : null,
          ].filter(Boolean),
        ),
      ].join(', ')
    : ''
  const state = !auto
    ? 'manual'
    : refreshing
      ? 'detecting'
      : found
        ? 'found'
        : failure
          ? 'failed'
          : 'never'
  const note =
    state === 'manual'
      ? t('settings.orbita.region.manualHint')
      : state === 'found'
        ? t('settings.orbita.region.autoFound', { place })
        : state === 'detecting'
          ? t('settings.orbita.region.autoDetecting')
          : state === 'failed'
            ? t('settings.orbita.region.autoFailed')
            : t('settings.orbita.region.autoNever')
  const everyConnect = t('settings.orbita.region.everyConnect')
  const windowsCountry = windows?.country
    ? /^[A-Z]{2}$/.test(windows.country)
      ? countryName(windows.country, language)
      : windows.country
    : '—'
  const zone = windows?.timeZone
    ? windows.utcOffsetMinutes == null
      ? windows.timeZone
      : `${windows.timeZone} (${offset(windows.utcOffsetMinutes)})`
    : '—'

  return (
    <>
      <SettingItem
        label={t('settings.orbita.region.country')}
        secondary={
          <span
            role="status"
            data-detection={state}
            className={state === 'failed' ? 'is-warn' : undefined}
          >
            {note}
          </span>
        }
      >
        {auto && (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={refreshing}
            onClick={() => void refresh()}
          >
            {t('settings.orbita.region.redetect')}
          </button>
        )}
        <OrbitaSelect
          label={t('settings.orbita.region.country')}
          value={auto ? AUTO_COUNTRY : (origin?.code ?? AUTO_COUNTRY)}
          options={[
            {
              value: AUTO_COUNTRY,
              label: t('settings.orbita.region.auto'),
              pinned: true,
            },
            ...options.map(({ code, name }) => ({ value: code, label: name })),
          ]}
          onChange={(choice) => void save(choice)}
        />
      </SettingItem>
      <SettingItem
        label={everyConnect}
        secondary={t('settings.orbita.region.everyConnectHint')}
      >
        <GuardState
          value={verge?.abysse_network_lookup_on_connect ?? false}
          valueProps="checked"
          onFormat={(_, checked: boolean) => checked}
          onGuard={(enabled) =>
            patchVerge({ abysse_network_lookup_on_connect: enabled })
          }
          onCatch={showNotice.error}
        >
          <Switch
            disabled={!verge}
            edge="end"
            slotProps={{ input: { 'aria-label': everyConnect } }}
          />
        </GuardState>
      </SettingItem>
      <div className="srow-set is-wide">
        <div className="srow-set-copy">
          <strong>{t('settings.orbita.region.windows')}</strong>
          <small>{t('settings.orbita.region.windowsHint')}</small>
        </div>
        <div className="row-actions">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => void open('regionLanguage')}
          >
            <OrbitaIcon name="external" />
            {t('settings.orbita.region.openRegion')}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => void open('dateTime')}
          >
            <OrbitaIcon name="external" />
            {t('settings.orbita.region.openTime')}
          </button>
        </div>
        <dl className="kv region-facts">
          <dt>{t('settings.orbita.region.uiLanguage')}</dt>
          <dd>{languageName(windows?.uiLanguage, locale)}</dd>
          <dt>{t('settings.orbita.region.format')}</dt>
          <dd>{languageName(windows?.formatLocale, locale)}</dd>
          <dt>{t('settings.orbita.region.windowsCountry')}</dt>
          <dd>{windowsCountry}</dd>
          <dt>{t('settings.orbita.region.timeZone')}</dt>
          <dd>{zone}</dd>
        </dl>
      </div>
      {/* Windows 11 only: elsewhere both render nothing. */}
      <SettingNetworkIcon />
      <SettingTaskbarClock />
    </>
  )
}
