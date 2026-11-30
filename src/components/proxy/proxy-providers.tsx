import { memo } from 'react'

import { useToolText } from '@/components/home/tool-format'
import { localeOf, withoutFlag } from '@/components/orbita/countries'
import { OrbitaIcon } from '@/components/profile/orbita-icon'
import parseTraffic from '@/utils/parse-traffic'

import type { ProxyProvider } from './use-proxy-providers'

const bytes = (value: number) => parseTraffic(value).join(' ')

/** The providers section title, with an update-all button when there is more than one. */
export function ProvidersHead({
  many,
  busy,
  unavailable,
  onUpdateAll,
}: {
  many: boolean
  busy: boolean
  unavailable: boolean
  onUpdateAll: () => void
}) {
  const { t } = useToolText()
  return (
    <div className="list-section">
      <span>
        {t('tools.groups.providers.title')}
        {unavailable && (
          <small>{t('tools.groups.providers.unavailable')}</small>
        )}
      </span>
      {many && (
        <button
          type="button"
          className="btn btn-ok btn-sm"
          disabled={busy}
          onClick={onUpdateAll}
        >
          <OrbitaIcon name="refresh" />
          {t('proxies.page.provider.actions.updateAll')}
        </button>
      )}
    </div>
  )
}

/** One provider: where it comes from, how many servers, when it was updated. */
export const ProviderRow = memo(function ProviderRow({
  provider,
  working,
  onUpdate,
}: {
  provider: ProxyProvider
  working: boolean
  onUpdate: (name: string) => void
}) {
  const { t, language, count, updated } = useToolText()
  const info = provider.subscriptionInfo
  const meta = [
    provider.vehicleType,
    count('servers', provider.proxyRecordIds.length),
    updated(provider.updatedAt),
    info?.total
      ? t('tools.groups.providers.usage', {
          used: bytes(info.upload + info.download),
          total: bytes(info.total),
        })
      : '',
    info?.expire
      ? t('tools.groups.providers.until', {
          date: new Date(info.expire * 1000).toLocaleDateString(
            localeOf(language),
          ),
        })
      : '',
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <div className="list-row">
      <span className="srow-ic">
        <OrbitaIcon name="layers" />
      </span>
      <span className="list-row-copy">
        <strong title={provider.name}>{withoutFlag(provider.name)}</strong>
        <small title={meta}>{meta}</small>
      </span>
      <button
        type="button"
        className="btn btn-ghost btn-sm"
        disabled={working}
        aria-label={`${t('proxies.page.provider.actions.update')}: ${provider.name}`}
        onClick={() => onUpdate(provider.name)}
      >
        <OrbitaIcon name="refresh" className={working ? 'is-spinning' : ''} />
        {working ? t('tools.updating') : t('proxies.page.provider.actions.update')}
      </button>
    </div>
  )
})
