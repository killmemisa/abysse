import {
  memo,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'

import { VirtualList } from '@/components/base'
import { useToolText } from '@/components/home/tool-format'
import { withoutFlag } from '@/components/orbita/countries'
import { Segmented } from '@/components/orbita/segmented'
import { OrbitaIcon } from '@/components/profile/orbita-icon'
import {
  useAbyssePing,
  useStandardRun,
  useTestingGroups,
} from '@/hooks/use-abysse-ping'
import { useProfiles } from '@/hooks/use-profiles'
import { useProxySelection } from '@/hooks/use-proxy-selection'
import { useVerge } from '@/hooks/use-verge'
import {
  useAppRefreshers,
  useProxiesData,
  useSystemData,
} from '@/providers/app-data-context'
import delayManager from '@/services/delay'
import {
  isInteractableMember,
  resolveMember,
  type ProxyGroupView,
  type ResolvedProxyMember,
} from '@/types/proxy-view'

import { ProxyEmptyState } from './proxy-empty-state'
import {
  resolveEmptyListReason,
  resolveProxyListState,
} from './proxy-empty-state-model'
import { MODES, type Mode } from './proxy-modes'
import { ProxyNode, type NodeAction } from './proxy-node'
import { ProviderRow, ProvidersHead } from './proxy-providers'
import type { ProxySortType } from './use-filter-sort'
import type { HeadState } from './use-head-state'
import { useProxyProviders, type ProxyProvider } from './use-proxy-providers'
import { useRenderList, type GroupRow } from './use-render-list'

/** The groups, then the subscription's providers, as in the mockup's groups sheet. */
type ListRow =
  | GroupRow
  | { kind: 'providers'; key: string }
  | {
      kind: 'provider'
      key: string
      provider: ProxyProvider
      first: boolean
      last: boolean
    }

const SORT_KEYS = ['sortDefault', 'sortDelay', 'sortName'] as const
/** Narrowest server cell that still shows a country, a city and the latency. */
const CELL = 236
const GAP = 6
/** Panel border, list padding, scrollbar gutters and the row's own padding. */
const CHROME = 46
const LIST_STYLE = {
  flex: 1,
  minHeight: 0,
  padding: '12px 4px',
  scrollbarGutter: 'stable both-edges',
} as const

const actionOf = (group: ProxyGroupView): NodeAction => {
  const type = group.type.toLowerCase()
  if (type === 'selector') return 'choose'
  if (type === 'urltest' || type === 'fallback') return 'pin'
  return 'locked'
}

function useStable<A extends unknown[], R>(fn: (...args: A) => R) {
  const ref = useRef(fn)
  ref.current = fn
  return useCallback((...args: A) => ref.current(...args), [])
}

interface HeadProps {
  group: ProxyGroupView
  headState: HeadState
  total: number
  open: boolean
  testing: boolean
  onHeadState: (group: string, patch: Partial<HeadState>) => void
  onTest: (group: ProxyGroupView) => void
}

const GroupHead = memo(function GroupHead({
  group,
  headState,
  total,
  open,
  testing,
  onHeadState,
  onTest,
}: HeadProps) {
  const { t, count, route } = useToolText()
  const { verge } = useVerge()
  const ping = useAbyssePing()
  const standard = useStandardRun()
  const abysse = !!verge?.abysse_ping
  // This group's check, while a press still stops it.
  const running =
    testing &&
    (abysse ? ping.running : standard.running && !standard.stopping)
  const typeKey: string = `tools.groups.types.${group.type}`
  const typeLabel = t(typeKey)
  const note = [
    typeLabel === typeKey ? group.type : typeLabel,
    count('servers', total),
    group.fixed
      ? t('tools.groups.pinnedNow', { name: route(group.fixed) })
      : group.now
        ? t('tools.groups.now', { name: route(group.now) })
        : '',
  ]
    .filter(Boolean)
    .join(' · ')
  const sort = SORT_KEYS[headState.sortType] ?? 'sortDefault'
  const label = running
    ? abysse && ping.total
      ? t('tools.progress', { done: ping.completed, total: ping.total })
      : t('tools.checking')
    : abysse && ping.seconds > 0
      ? t('tools.groups.retryIn', { seconds: ping.seconds })
      : testing || (!abysse && standard.stopping)
        ? t('home.abysse.stopping')
        : t('tools.groups.test')

  return (
    <div className="grp-head">
      <span className="srow-ic">
        <OrbitaIcon name="grid" />
      </span>
      <span className="grow">
        <strong title={group.name}>{withoutFlag(group.name)}</strong>
        <small title={note}>{note}</small>
      </span>
      <button
        type="button"
        className="icon-btn"
        aria-pressed={headState.sortType !== 0}
        title={t(`proxies.page.tooltips.${sort}`)}
        aria-label={t(`proxies.page.tooltips.${sort}`)}
        onClick={() =>
          onHeadState(group.name, {
            sortType: ((headState.sortType + 1) % 3) as ProxySortType,
          })
        }
      >
        <OrbitaIcon name="sort" />
      </button>
      <button
        type="button"
        className={`btn btn-ghost btn-sm grp-test${running ? ' is-running' : ''}`}
        aria-busy={testing}
        aria-label={
          running ? `${t('home.abysse.stopCheck')} · ${label}` : label
        }
        title={running ? t('home.abysse.stopCheck') : label}
        disabled={
          !running &&
          (testing ||
            (abysse ? ping.blocked : standard.stopping) ||
            group.members.length === 0)
        }
        onClick={() => (running ? delayManager.stop() : onTest(group))}
      >
        <OrbitaIcon name={running ? 'stop' : 'bolt'} />
        <span>{label}</span>
      </button>
      <button
        type="button"
        className="icon-btn grp-fold"
        aria-expanded={open}
        aria-label={
          open ? t('tools.groups.collapse') : t('tools.groups.expand')
        }
        title={open ? t('tools.groups.collapse') : t('tools.groups.expand')}
        onClick={() => onHeadState(group.name, { open: !open })}
      >
        <OrbitaIcon name="chevron-down" />
      </button>
    </div>
  )
})

interface RowProps {
  row: GroupRow
  columns: number
  testing: boolean
  onHeadState: HeadProps['onHeadState']
  onTest: HeadProps['onTest']
  onPick: (group: ProxyGroupView, member: ResolvedProxyMember) => void
}

const Row = memo(function Row({
  row,
  columns,
  testing,
  onHeadState,
  onTest,
  onPick,
}: RowProps) {
  const { t } = useToolText()
  if (row.kind === 'head')
    return (
      <div className={`grp-item${row.open ? '' : ' is-collapsed is-last'}`}>
        <GroupHead
          group={row.group}
          headState={row.headState}
          total={row.total}
          open={row.open}
          testing={testing}
          onHeadState={onHeadState}
          onTest={onTest}
        />
      </div>
    )
  if (row.kind === 'empty')
    return (
      <div className="grp-item is-last">
        <div className="grp-empty">{t('tools.groups.groupEmpty')}</div>
      </div>
    )
  const { group } = row
  const action = actionOf(group)
  return (
    <div
      className={`grp-item${row.first ? ' is-first' : ''}${row.last ? ' is-last' : ''}`}
    >
      <div className="grp-nodes" style={{ ['--cols' as string]: columns }}>
        {row.members.map(({ memberIndex, member }) => (
          <ProxyNode
            key={memberIndex}
            group={group}
            member={member}
            selected={group.now === member.ref.name}
            pinned={!!group.fixed && group.fixed === member.ref.name}
            action={action}
            onPick={onPick}
          />
        ))}
      </div>
    </div>
  )
})

interface Props {
  mode: Mode
  onModeChange: (mode: Mode) => void
  /** Shown above the list: a chain left on from the old window. */
  notice?: ReactNode
}

/** The groups of the active subscription in one glass panel; the providers follow them. */
export const ProxyGroups = ({ mode, onModeChange, notice }: Props) => {
  const { t, language } = useToolText()
  const { verge } = useVerge()
  const { profiles, isLoading: isProfilesLoading } = useProfiles()
  const { proxyView, isProxyViewPending, isProxyViewError } = useProxiesData()
  const { runningMode, isRunningModePending } = useSystemData()
  const { refreshProxy } = useAppRefreshers()
  const panelRef = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [query, setQuery] = useState('')
  // Shared with every screen: a check started here and left still shows when you come back.
  const testingGroups = useTestingGroups()

  useLayoutEffect(() => {
    const panel = panelRef.current
    if (!panel) return
    const observer = new ResizeObserver(() => setWidth(panel.clientWidth))
    observer.observe(panel)
    // The first layout needs the columns before paint, not a frame later.
    setWidth(panel.clientWidth)
    return () => observer.disconnect()
  }, [])

  const fit = (cell: number) =>
    Math.max(1, Math.floor((width - CHROME + GAP) / (cell + GAP)))
  const configured = verge?.proxy_layout_column ?? 0
  const columns = Math.min(
    6,
    configured > 0 && configured < 6
      ? Math.min(configured, fit(150))
      : fit(CELL),
  )
  const { rows, setHeadState } = useRenderList(mode, columns, query, language)
  const {
    providers,
    unavailable,
    updating,
    busy,
    updateOne,
    updateAll,
  } = useProxyProviders()
  const needle = query.trim().toLocaleLowerCase()
  const listRows = useMemo<ListRow[]>(() => {
    const shown = needle
      ? providers.filter(({ name }) => name.toLocaleLowerCase().includes(needle))
      : providers
    if (rows.length === 0 || (!shown.length && !(unavailable && !needle)))
      return rows
    return [
      ...rows,
      { kind: 'providers', key: 'providers' },
      ...shown.map((provider, index) => ({
        kind: 'provider' as const,
        key: `provider:${provider.name}`,
        provider,
        first: index === 0,
        last: index === shown.length - 1,
      })),
    ]
  }, [needle, providers, rows, unavailable])
  const onUpdateProvider = useStable((name: string) => {
    updateOne(name).catch(() => {})
  })
  const onUpdateAll = useStable(() => {
    updateAll().catch(() => {})
  })

  const { handleProxyGroupChange } = useProxySelection({
    onSuccess: () => void refreshProxy(),
    onError: () => void refreshProxy(),
  })
  const onPick = useStable(
    (group: ProxyGroupView, member: ResolvedProxyMember) => {
      if (actionOf(group) === 'locked' || !isInteractableMember(member)) return
      handleProxyGroupChange(group, { name: member.ref.name })
    },
  )
  const onTest = useStable((group: ProxyGroupView) => {
    if (!proxyView || delayManager.getTestingGroups().has(group.name)) return
    if (verge?.abysse_ping && !delayManager.canStartPing) return
    const members = group.members
      .map((member) => resolveMember(proxyView, member))
      .filter(isInteractableMember)
    delayManager.setUrl(
      group.name,
      group.testUrl ||
        verge?.default_latency_test?.trim() ||
        'http://cp.cloudflare.com/generate_204',
    )
    void delayManager
      .checkListDelay(
        members,
        group.name,
        verge?.default_latency_timeout || 10000,
      )
      .finally(() => void refreshProxy())
  })

  const listState = resolveProxyListState({
    mode,
    profiles,
    isProfilesPending: !profiles && isProfilesLoading,
    isProxyViewPending,
    isRunningModePending,
  })

  let content: ReactNode
  if (listState.kind === 'direct')
    content = (
      <div className="tool-state">
        <OrbitaIcon name="direct" />
        <strong>{t('tools.groups.direct.title')}</strong>
        <span>{t('tools.groups.direct.hint')}</span>
      </div>
    )
  else if (listState.kind === 'loading')
    content = (
      <div className="tool-state" role="status">
        <span className="spinner" />
        <span>{t('tools.groups.loading')}</span>
      </div>
    )
  else if (listState.kind === 'empty')
    content = <ProxyEmptyState reason={listState.reason} />
  else if (rows.length === 0)
    content = query.trim() ? (
      <div className="tool-state" role="status">
        <OrbitaIcon name="search" />
        <strong>{t('tools.nothingFound')}</strong>
        <span>
          {t('tools.groups.nothingFoundHint', { query: query.trim() })}
        </span>
      </div>
    ) : (
      <ProxyEmptyState
        reason={resolveEmptyListReason({ runningMode, isProxyViewError })}
      />
    )
  else
    content = (
      <VirtualList
        count={listRows.length}
        estimateSize={44}
        getItemKey={(index) => listRows[index].key}
        style={LIST_STYLE}
        renderItem={(index) => {
          const row = listRows[index]
          if (row.kind === 'providers')
            return (
              <ProvidersHead
                many={providers.length > 1}
                busy={busy}
                unavailable={unavailable}
                onUpdateAll={onUpdateAll}
              />
            )
          if (row.kind === 'provider')
            return (
              <div
                className={`list-item${row.first ? ' is-first' : ''}${row.last ? ' is-last' : ''}`}
              >
                <ProviderRow
                  provider={row.provider}
                  working={!!updating[row.provider.name]}
                  onUpdate={onUpdateProvider}
                />
              </div>
            )
          return (
            <Row
              row={row}
              columns={columns}
              testing={
                row.kind === 'head' && testingGroups.has(row.group.name)
              }
              onHeadState={setHeadState}
              onTest={onTest}
              onPick={onPick}
            />
          )
        }}
      />
    )

  return (
    <div className="tool-panel glass" ref={panelRef}>
      <div className="tool-bar">
        <label className="search">
          <OrbitaIcon name="search" />
          <input
            type="search"
            autoComplete="off"
            value={query}
            placeholder={t('home.abysse.searchServer')}
            aria-label={t('home.abysse.searchServer')}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <Segmented
          label={t('settings.orbita.mode.title')}
          value={mode}
          options={MODES.map((value) => ({
            value,
            label: t(`settings.orbita.mode.${value}`),
          }))}
          onChange={(value) => {
            if (value !== mode) onModeChange(value)
          }}
        />
      </div>
      {notice}
      {content}
    </div>
  )
}
