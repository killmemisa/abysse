import { memo } from 'react'
import type { RuleProvider } from 'tauri-plugin-mihomo-api'

import { useToolText } from '@/components/home/tool-format'
import { OrbitaIcon } from '@/components/profile/orbita-icon'

const word = (value: string | { Unknown: string }) =>
  typeof value === 'string' ? value : value.Unknown

/** The rule sets section title, with an update-all button when there is more than one. */
export function RuleSetsHead({
  many,
  busy,
  onUpdateAll,
}: {
  many: boolean
  busy: boolean
  onUpdateAll: () => void
}) {
  const { t } = useToolText()
  return (
    <div className="list-section">
      <span>{t('tools.rules.sets')}</span>
      {many && (
        <button
          type="button"
          className="btn btn-ok btn-sm"
          disabled={busy}
          onClick={onUpdateAll}
        >
          <OrbitaIcon name="refresh" />
          {t('rules.page.provider.actions.updateAll')}
        </button>
      )}
    </div>
  )
}

/** One rule set: its source, kind, size and last update, with its own update. */
export const RuleSetRow = memo(function RuleSetRow({
  name,
  provider,
  working,
  onUpdate,
}: {
  name: string
  provider: RuleProvider
  working: boolean
  onUpdate: (name: string) => void
}) {
  const { t, count, updated } = useToolText()
  const meta = [
    word(provider.vehicleType),
    word(provider.behavior),
    count('rules', provider.ruleCount),
    updated(provider.updatedAt),
  ].join(' · ')
  return (
    <div className="list-row">
      <span className="srow-ic">
        <OrbitaIcon name="sort" />
      </span>
      <span className="list-row-copy">
        <strong title={name}>{name}</strong>
        <small title={meta}>{meta}</small>
      </span>
      <button
        type="button"
        className="btn btn-ghost btn-sm"
        disabled={working}
        aria-label={`${t('rules.page.provider.actions.update')}: ${name}`}
        onClick={() => onUpdate(name)}
      >
        <OrbitaIcon name="refresh" className={working ? 'is-spinning' : ''} />
        {working ? t('tools.updating') : t('rules.page.provider.actions.update')}
      </button>
    </div>
  )
})
