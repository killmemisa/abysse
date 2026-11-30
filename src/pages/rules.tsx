import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { RuleProvider } from 'tauri-plugin-mihomo-api'

import { VirtualList, type VirtualListHandle } from '@/components/base'
import { useToolText } from '@/components/home/tool-format'
import { ToolHead } from '@/components/home/tool-head'
import { OrbitaIcon } from '@/components/profile/orbita-icon'
import RuleItem from '@/components/rule/rule-item'
import { RuleSetRow, RuleSetsHead } from '@/components/rule/rule-providers'
import { ruleTypeName } from '@/components/rule/rule-types'
import { useRuleProviders } from '@/components/rule/use-rule-providers'
import { useVisibility } from '@/hooks/use-visibility'
import { useAppRefreshers, useRulesData } from '@/providers/app-data-context'

const LIST_STYLE = { flex: 1, minHeight: 0, scrollbarGutter: 'stable' } as const

type Row =
  | {
      kind: 'rule'
      key: string
      lineNo: number
      type: string
      payload: string
      target: string
      targetLabel: string
    }
  | { kind: 'sets'; key: string }
  | {
      kind: 'set'
      key: string
      name: string
      provider: RuleProvider
      first: boolean
      last: boolean
    }

const RulesPage = () => {
  const { t, count, route } = useToolText()
  const { rules = [] } = useRulesData()
  const { refreshRules, refreshRuleProviders } = useAppRefreshers()
  const { providers, updating, busy, updateOne, updateAll } = useRuleProviders()
  const [query, setQuery] = useState('')
  const listRef = useRef<VirtualListHandle>(null)
  const pageVisible = useVisibility()

  // Read the rules again on every visit and whenever the window comes back.
  useEffect(() => {
    if (!pageVisible) return
    refreshRules()
    refreshRuleProviders()
  }, [refreshRules, refreshRuleProviders, pageVisible])

  const all = useMemo(
    () =>
      rules.map((rule, index) => ({
        kind: 'rule' as const,
        key: `rule:${index}`,
        lineNo: index + 1,
        type: ruleTypeName(rule.type),
        payload: rule.payload ?? '',
        target: rule.proxy,
        targetLabel: route(rule.proxy),
      })),
    [route, rules],
  )
  const needle = query.trim().toLocaleLowerCase()
  const shown = useMemo(
    () =>
      needle
        ? all.filter((rule) =>
            `${rule.type} ${rule.payload} ${rule.target} ${rule.targetLabel}`
              .toLocaleLowerCase()
              .includes(needle),
          )
        : all,
    [all, needle],
  )
  // The sets follow the rules, as in the mockup; a search keeps the ones it names.
  const rows = useMemo<Row[]>(() => {
    const sets = needle
      ? providers.filter(([name]) => name.toLocaleLowerCase().includes(needle))
      : providers
    if (!sets.length) return shown
    return [
      ...shown,
      { kind: 'sets', key: 'sets' },
      ...sets.map(([name, provider], index) => ({
        kind: 'set' as const,
        key: `set:${name}`,
        name,
        provider,
        first: index === 0,
        last: index === sets.length - 1,
      })),
    ]
  }, [needle, providers, shown])
  const setsIndex = rows.findIndex((row) => row.kind === 'sets')

  const onUpdate = useCallback(
    (name: string) => {
      updateOne(name).catch(() => {})
    },
    [updateOne],
  )

  const title = t('settings.orbita.tools.rules.title')
  return (
    <section
      className="page page-tool page-tool-rules is-current"
      aria-label={title}
    >
      <ToolHead title={title} summary={t('tools.rules.summary')} />
      <div className="tool-panel glass">
        <div className="tool-bar">
          <label className="search">
            <OrbitaIcon name="search" />
            <input
              type="search"
              autoComplete="off"
              value={query}
              placeholder={t('tools.rules.search')}
              aria-label={t('tools.rules.search')}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          {all.length > 0 && (
            <span className="tool-bar-count">
              {needle
                ? t('tools.rules.shown', {
                    shown: shown.length,
                    total: all.length,
                  })
                : count('rules', all.length)}
            </span>
          )}
          {setsIndex > 0 && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() =>
                listRef.current?.scrollToIndex(setsIndex, { align: 'start' })
              }
            >
              <OrbitaIcon name="arrow-down" />
              {t('tools.rules.sets')}
            </button>
          )}
        </div>
        {rows.length > 0 ? (
          <VirtualList
            ref={listRef}
            count={rows.length}
            estimateSize={38}
            getItemKey={(index) => rows[index].key}
            style={LIST_STYLE}
            renderItem={(index) => {
              const row = rows[index]
              if (row.kind === 'sets')
                return (
                  <RuleSetsHead
                    many={providers.length > 1}
                    busy={busy}
                    onUpdateAll={() => {
                      updateAll().catch(() => {})
                    }}
                  />
                )
              if (row.kind === 'set')
                return (
                  <div
                    className={`list-item${row.first ? ' is-first' : ''}${row.last ? ' is-last' : ''}`}
                  >
                    <RuleSetRow
                      name={row.name}
                      provider={row.provider}
                      working={!!updating[row.name]}
                      onUpdate={onUpdate}
                    />
                  </div>
                )
              return (
                <RuleItem
                  lineNo={row.lineNo}
                  type={row.type}
                  payload={row.payload}
                  target={row.target}
                  targetLabel={row.targetLabel}
                  restLabel={t('tools.rules.rest')}
                />
              )
            }}
          />
        ) : (
          <div className="tool-state" role="status">
            <OrbitaIcon name={needle ? 'search' : 'sort'} />
            <strong>
              {needle ? t('tools.nothingFound') : t('tools.rules.emptyTitle')}
            </strong>
            <span>
              {needle
                ? t('tools.rules.nothingFoundHint', { query: query.trim() })
                : t('tools.rules.emptyHint')}
            </span>
          </div>
        )}
      </div>
    </section>
  )
}

export default RulesPage
