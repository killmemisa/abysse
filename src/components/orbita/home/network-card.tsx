import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { OrbitaIcon } from '@/components/profile/orbita-icon'
import type { LookupFailure, NetworkLookup } from '@/services/cmds'

import { countryName, localeOf } from '../countries'
import { Flag } from '../flag'

/** `UTC+03:00 · 14:05`: the zone's offset now and the time there. */
function zoneTime(zone: string, locale: string) {
  try {
    const now = new Date()
    const time = new Intl.DateTimeFormat(locale, {
      timeZone: zone,
      hour: '2-digit',
      minute: '2-digit',
    }).format(now)
    const offset = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      timeZoneName: 'longOffset',
    })
      .formatToParts(now)
      .find((part) => part.type === 'timeZoneName')
      ?.value.replace('GMT', 'UTC')
    return [offset === 'UTC' ? 'UTC+00:00' : offset, time]
      .filter(Boolean)
      .join(' · ')
  } catch {
    return ''
  }
}

export interface NetworkCardProps {
  id: string
  title: string
  /** Where the address was asked: past the VPN or through the server. */
  note: string
  lookup: NetworkLookup | undefined
  loading: boolean
  /** Why the last refresh failed, while the earlier answer is still shown. */
  refreshFailure?: LookupFailure | null
  /** The country the server's name declares, to compare with where its address is. */
  declared?: string | null
  onRefresh: () => void
}

/** Provider, organization, place, time zone and the address, hidden until asked. */
export function NetworkCard({
  id,
  title,
  note,
  lookup,
  loading,
  refreshFailure,
  declared,
  onRefresh,
}: NetworkCardProps) {
  const { t, i18n } = useTranslation()
  const language = i18n.resolvedLanguage || 'en'
  const [revealed, setRevealed] = useState(false)
  const info = lookup?.info
  const measured = lookup?.measuredAt
    ? new Date(lookup.measuredAt).toLocaleString(localeOf(language), {
        dateStyle: 'short',
        timeStyle: 'short',
      })
    : ''
  const place = info
    ? [
        ...new Set(
          [
            info.city,
            info.region,
            info.country ? countryName(info.country, language) : null,
          ].filter(Boolean),
        ),
      ].join(', ')
    : ''

  return (
    <div className="ginfo" id={id} role="group" aria-label={title}>
      <header>
        <strong title={title}>{title}</strong>
        <button
          type="button"
          className="ginfo-button"
          aria-label={t('home.abysse.network.refresh')}
          title={t('home.abysse.network.refresh')}
          disabled={loading}
          onClick={onRefresh}
        >
          <OrbitaIcon name="refresh" className={loading ? 'is-spinning' : ''} />
        </button>
      </header>
      {!info ? (
        <p
          className={`ginfo-note${loading || !(lookup?.failure ?? refreshFailure) ? '' : ' is-warn'}`}
          role="status"
        >
          {loading
            ? t('home.abysse.network.loading')
            : (lookup?.failure ?? refreshFailure)
              ? t(
                  `home.abysse.network.failures.${lookup?.failure ?? refreshFailure ?? 'noAnswer'}`,
                )
              : t('home.abysse.network.never')}
        </p>
      ) : (
        <dl className="ginfo-rows">
          <dt>{t('home.abysse.network.isp')}</dt>
          <dd>
            {info.isp ?? '—'}
            {info.asn ? <small>AS{info.asn}</small> : null}
          </dd>
          <dt>{t('home.abysse.network.organization')}</dt>
          <dd>{info.organization ?? info.isp ?? '—'}</dd>
          <dt>{t('home.abysse.network.location')}</dt>
          <dd className="ginfo-place">
            {info.country && <Flag code={info.country} />}
            <span>{place || '—'}</span>
          </dd>
          <dt>{t('home.abysse.network.timezone')}</dt>
          <dd>
            {info.timezone ?? '—'}
            {info.timezone && (
              <span className="ginfo-sub">
                {zoneTime(info.timezone, localeOf(language))}
              </span>
            )}
          </dd>
          <dt>{t('home.abysse.network.ip')}</dt>
          <dd className="ginfo-ip">
            <span data-revealed={revealed}>
              {revealed ? info.ip : '•••.•••.•••.•••'}
            </span>
            <button
              type="button"
              className="ginfo-button"
              aria-pressed={revealed}
              aria-label={
                revealed
                  ? t('home.abysse.network.hideIp')
                  : t('home.abysse.network.showIp')
              }
              title={
                revealed
                  ? t('home.abysse.network.hideIp')
                  : t('home.abysse.network.showIp')
              }
              onClick={() => setRevealed((value) => !value)}
            >
              <OrbitaIcon name={revealed ? 'eye-off' : 'eye'} />
            </button>
          </dd>
        </dl>
      )}
      {info?.country && declared && declared !== info.country && (
        <p className="ginfo-note is-warn">
          {t('home.abysse.network.declared', {
            country: countryName(declared, language),
          })}
        </p>
      )}
      {info && refreshFailure && !loading && (
        <p className="ginfo-note is-warn" role="status">
          {t('home.abysse.network.refreshFailed', {
            reason: t(`home.abysse.network.failures.${refreshFailure}`),
          })}
        </p>
      )}
      <p className="ginfo-foot">
        {[note, info?.source, info ? measured : ''].filter(Boolean).join(' · ')}
      </p>
    </div>
  )
}
