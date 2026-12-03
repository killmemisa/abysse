import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { useLockFn } from 'ahooks'
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { closeAllConnections, closeConnection } from 'tauri-plugin-mihomo-api'

import { VirtualList } from '@/components/base'
import { getConnectionStartTime } from '@/components/connection/connection-row-view'
import { ServiceIcon } from '@/components/connection/service-icon'
import { hostIcon, processIcon } from '@/components/connection/service-icons'
import {
  declaredCountry,
  localeOf,
  withoutFlag,
} from '@/components/orbita/countries'
import { Flag } from '@/components/orbita/flag'
import { OrbitaIcon } from '@/components/profile/orbita-icon'
import { useConnectionData } from '@/hooks/use-connection-data'
import { serverLabel, useServerMarks } from '@/hooks/use-server-marks'
import { useVisibility } from '@/hooks/use-visibility'
import { mutate } from '@/services/mutate'
import { showNotice } from '@/services/notice-service'
import parseTraffic, { perSecond } from '@/utils/parse-traffic'

type SortKey = 'host' | 'app' | 'route' | 'down' | 'speed' | 'time'
type Sort = { key: SortKey; asc: boolean }
type Kind = 'active' | 'closed'
type Frozen = {
  active: IConnectionsItem[]
  closed: IConnectionsItem[]
  downloadTotal: number
  uploadTotal: number
  now: number
}

const EMPTY: IConnectionsItem[] = []
const TEXT_SORT: SortKey[] = ['host', 'app', 'route']
const COLUMNS: { key: SortKey; num?: boolean; narrow?: string }[] = [
  { key: 'host' },
  { key: 'app' },
  { key: 'route', narrow: ' col-route' },
  { key: 'down', num: true },
  { key: 'speed', num: true },
  { key: 'time', num: true, narrow: ' col-time' },
]

const hostOf = ({ metadata }: IConnectionsItem) =>
  metadata.host || metadata.destinationIP || metadata.remoteDestination || ''
const appOf = (connection: IConnectionsItem) =>
  connection.metadata.process || ''
// The core lists the chain from the node that carries the traffic up to the top group.
const nodeOf = (connection: IConnectionsItem) => connection.chains[0] ?? ''
const speedOf = (connection: IConnectionsItem) =>
  (connection.curDownload ?? 0) + (connection.curUpload ?? 0)

const sortValue = (connection: IConnectionsItem, key: SortKey) =>
  key === 'host'
    ? hostOf(connection)
    : key === 'app'
      ? appOf(connection)
      : key === 'route'
        ? nodeOf(connection)
        : key === 'down'
          ? connection.download
          : key === 'speed'
            ? speedOf(connection)
            : getConnectionStartTime(connection)

function tint(text: string) {
  let hue = 0
  for (let i = 0; i < text.length; i += 1)
    hue = (hue * 31 + text.charCodeAt(i)) % 360
  return `hsl(${hue} 44% 40%)`
}

const bytes = (value: number) => parseTraffic(value).join(' ')
const pad = (value: number) => String(value).padStart(2, '0')
function duration(ms: number) {
  const total = Math.max(0, Math.floor(ms / 1000))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  return hours
    ? `${hours}:${pad(minutes)}:${pad(seconds)}`
    : `${minutes}:${pad(seconds)}`
}

// The service the host belongs to; a host nothing identifies keeps its letter.
function HostIcon({
  connection,
  large,
}: {
  connection: IConnectionsItem
  large?: boolean
}) {
  const host = hostOf(connection) || '?'
  return (
    <ServiceIcon
      name={hostIcon(connection.metadata.host)}
      large={large}
      fallback={
        <span className="host-ico" style={{ background: tint(host) }}>
          {host[0].toUpperCase()}
        </span>
      }
    />
  )
}

// The program by its executable alone; a named one nothing identifies gets a neutral mark.
function AppCell({ connection }: { connection: IConnectionsItem }) {
  const name = appOf(connection)
  if (!name) return <span className="cell">—</span>
  return (
    <span className="cell proc">
      <ServiceIcon
        name={processIcon(name)}
        fallback={
          <span className="app-ico">
            <OrbitaIcon name="grid" />
          </span>
        }
      />
      <span>{name}</span>
    </span>
  )
}

function Rate({ value, idle }: { value: number; idle: string }) {
  if (!value) return <>{idle}</>
  const [amount, unit] = parseTraffic(value)
  return (
    <>
      <b>{amount}</b> {unit}{perSecond()}
    </>
  )
}

const ConnectionsPage = () => {
  const { t, i18n } = useTranslation()
  const serverMarks = useServerMarks()
  const route = (node: string) =>
    node === 'DIRECT'
      ? t('shared.routes.direct')
      : node === 'REJECT'
        ? t('shared.routes.reject')
        : serverLabel(node, i18n.resolvedLanguage || 'en', serverMarks)
  const pageVisible = useVisibility()
  const [kind, setKind] = useState<Kind>('active')
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<Sort>({ key: 'time', asc: false })
  const [openId, setOpenId] = useState<string | null>(null)
  // Rows closed here fade out at once and leave when the core drops them.
  const [closing, setClosing] = useState<ReadonlySet<string>>(() => new Set())
  const [frozen, setFrozen] = useState<Frozen | null>(null)
  const [clock, setClock] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setClock(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])

  const {
    response: { data },
    clearClosedConnections,
  } = useConnectionData({ enabled: pageVisible })
  const live = {
    active: data?.activeConnections ?? EMPTY,
    closed: data?.closedConnections ?? EMPTY,
    downloadTotal: data?.downloadTotal ?? 0,
    uploadTotal: data?.uploadTotal ?? 0,
    now: clock,
  }
  const shown = frozen ?? live
  const source = kind === 'active' ? shown.active : shown.closed
  const closed = kind === 'closed'

  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const list = needle
      ? source.filter(
          (connection) =>
            hostOf(connection).toLowerCase().includes(needle) ||
            (connection.metadata.destinationIP || '').includes(needle) ||
            appOf(connection).toLowerCase().includes(needle),
        )
      : [...source]
    const direction = sort.asc ? 1 : -1
    return list.sort((a, b) => {
      const x = sortValue(a, sort.key)
      const y = sortValue(b, sort.key)
      return (
        (typeof x === 'string' && typeof y === 'string'
          ? x.localeCompare(y)
          : Number(x) - Number(y)) * direction
      )
    })
  }, [source, query, sort])
  const detail = openId
    ? (rows.find((connection) => connection.id === openId) ?? null)
    : null
  const detailCountry = detail ? declaredCountry(nodeOf(detail)) : null

  const down = shown.active.reduce(
    (sum, connection) => sum + (connection.curDownload ?? 0),
    0,
  )
  const up = shown.active.reduce(
    (sum, connection) => sum + (connection.curUpload ?? 0),
    0,
  )
  const idle = t('connections.page.orbita.idle')
  const headers: Record<SortKey, string> = {
    host: t('connections.components.fields.host'),
    app: t('connections.page.orbita.app'),
    route: t('connections.page.abysse.route'),
    down: t('shared.labels.downloaded'),
    speed: t('connections.page.orbita.speed'),
    time: t(
      closed
        ? 'connections.page.orbita.started'
        : 'connections.page.orbita.time',
    ),
  }
  const timeOf = (connection: IConnectionsItem) =>
    closed
      ? new Date(getConnectionStartTime(connection)).toLocaleTimeString(
          localeOf(i18n.language),
        )
      : duration(shown.now - getConnectionStartTime(connection))

  const closeOne = useLockFn(async (id: string) => {
    const restore = () =>
      setClosing((current) => {
        if (!current.has(id)) return current
        const next = new Set(current)
        next.delete(id)
        return next
      })
    setClosing((current) => new Set(current).add(id))
    try {
      await closeConnection(id)
      // A row the core still reports a while later comes back.
      window.setTimeout(restore, 3000)
    } catch (error) {
      restore()
      showNotice.error(error)
    }
  })
  const closeAll = useLockFn(async () => {
    try {
      await mutate(() => closeAllConnections(), {
        id: 'close-all-connections',
        errorNotice: false,
      })
    } catch (error) {
      showNotice.error(error)
    }
  })
  const copyHost = async (connection: IConnectionsItem) => {
    const host = hostOf(connection)
    if (!host) return
    try {
      await writeText(host)
      showNotice.success(
        'shared.feedback.notifications.common.copySuccess',
        1200,
      )
    } catch (error) {
      showNotice.error(error)
    }
  }
  const selectKind = (next: Kind) => {
    setKind(next)
    setOpenId(null)
  }

  return (
    <section
      className="page page-connections is-current"
      aria-label={t('connections.page.title')}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && openId) setOpenId(null)
      }}
    >
      <header className="page-head">
        <div>
          <h2>{t('connections.page.title')}</h2>
          <div className="stats">
            {(['active', 'closed'] as const).map((name) => (
              <button
                key={name}
                type="button"
                className="stat stat-tab"
                aria-pressed={kind === name}
                onClick={() => selectKind(name)}
              >
                <b>{shown[name].length}</b>
                {t(`connections.components.actions.${name}`).toLowerCase()}
              </button>
            ))}
            <span className="stat">
              <OrbitaIcon name="down" />
              <b>{bytes(down)}{perSecond()}</b>
            </span>
            <span className="stat">
              <OrbitaIcon name="up" />
              <b>{bytes(up)}{perSecond()}</b>
            </span>
            <span className="stat">
              {t('connections.page.orbita.total')}{' '}
              <b>{bytes(shown.downloadTotal + shown.uploadTotal)}</b>
            </span>
            {frozen && (
              <span className="stat stat-frozen" role="status">
                {t('connections.page.orbita.frozen')}
              </span>
            )}
          </div>
        </div>
        <div className="head-actions">
          <label className="search">
            <OrbitaIcon name="search" />
            <input
              type="search"
              autoComplete="off"
              placeholder={t('connections.page.orbita.search')}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <button
            type="button"
            className="btn btn-ghost icon-only"
            aria-pressed={!!frozen}
            title={t(
              frozen
                ? 'connections.page.orbita.resume'
                : 'connections.page.orbita.pause',
            )}
            aria-label={t(
              frozen
                ? 'connections.page.orbita.resume'
                : 'connections.page.orbita.pause',
            )}
            onClick={() => setFrozen(frozen ? null : live)}
          >
            <OrbitaIcon name={frozen ? 'play' : 'pause'} />
          </button>
          <button
            type="button"
            className="btn btn-danger"
            disabled={source.length === 0}
            onClick={closed ? clearClosedConnections : closeAll}
          >
            {/* One width on both tabs: the button holds both labels. */}
            <span className="btn-twin">
              <span className={closed ? 'is-off' : undefined}>
                {t('shared.actions.closeAll')}
              </span>
              <span className={closed ? undefined : 'is-off'}>
                {t('shared.actions.clear')}
              </span>
            </span>
          </button>
        </div>
      </header>
      <div className="table glass" role="table">
        <div className="trow thead" role="row">
          {COLUMNS.map(({ key, num, narrow }) => (
            <button
              key={key}
              type="button"
              role="columnheader"
              aria-sort={
                sort.key !== key
                  ? 'none'
                  : sort.asc
                    ? 'ascending'
                    : 'descending'
              }
              className={`th${num ? ' num' : ''}${narrow ?? ''}${sort.key === key ? ' is-sorted' : ''}${sort.key === key && sort.asc ? ' is-asc' : ''}`}
              onClick={() =>
                setSort(
                  sort.key === key
                    ? { key, asc: !sort.asc }
                    : { key, asc: TEXT_SORT.includes(key) },
                )
              }
            >
              {headers[key]}
            </button>
          ))}
          <span className="th" />
        </div>
        {rows.length === 0 ? (
          <div className="empty">
            <OrbitaIcon name="route" />
            <strong>{t('connections.page.orbita.emptyTitle')}</strong>
            <span>
              {t(
                query.trim()
                  ? 'connections.page.orbita.emptySearch'
                  : closed
                    ? 'connections.page.orbita.emptyClosed'
                    : 'connections.page.orbita.emptyHint',
              )}
            </span>
          </div>
        ) : (
          <VirtualList
            key={kind}
            count={rows.length}
            estimateSize={44}
            getItemKey={(index) => rows[index].id}
            style={{ flex: 1, minHeight: 0, scrollbarGutter: 'stable' }}
            renderItem={(index) => {
              const connection = rows[index]
              const node = nodeOf(connection)
              const code = declaredCountry(node)
              return (
                <div
                  className={`trow crow${connection.id === openId ? ' is-open' : ''}${closing.has(connection.id) ? ' is-closing' : ''}`}
                  role="row"
                  tabIndex={0}
                  onClick={() => setOpenId(connection.id)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') setOpenId(connection.id)
                  }}
                >
                  <span className="cell host">
                    <HostIcon connection={connection} />
                    <span>{hostOf(connection)}</span>
                  </span>
                  <AppCell connection={connection} />
                  <span className="cell route col-route">
                    {code && <Flag code={code} />}
                    <span>{route(node)}</span>
                  </span>
                  <span className="cell num">{bytes(connection.download)}</span>
                  <span
                    className={`cell num speed-cell${!closed && speedOf(connection) ? '' : ' is-idle'}`}
                  >
                    {closed ? (
                      '—'
                    ) : (
                      <Rate value={speedOf(connection)} idle={idle} />
                    )}
                  </span>
                  <span className="cell num col-time">
                    {timeOf(connection)}
                  </span>
                  {closed ? (
                    <span />
                  ) : (
                    <button
                      type="button"
                      className="row-x"
                      title={t('connections.components.actions.closeConnection')}
                      aria-label={t(
                        'connections.components.actions.closeConnection',
                      )}
                      onClick={(event) => {
                        event.stopPropagation()
                        void closeOne(connection.id)
                      }}
                    >
                      <OrbitaIcon name="close" />
                    </button>
                  )}
                </div>
              )
            }}
          />
        )}
      </div>
      {detail && (
        <aside
          className="drawer glass"
          aria-label={t('connections.components.actions.details')}
        >
          <div className="drawer-head">
            <HostIcon connection={detail} large />
            <div>
              <h3>{hostOf(detail)}</h3>
              <small>
                {[
                  appOf(detail),
                  `${detail.metadata.network} · ${detail.metadata.type}`,
                ]
                  .filter(Boolean)
                  .join(', ')}
              </small>
            </div>
            <button
              type="button"
              className="icon-btn"
              aria-label={t('connections.page.orbita.closePanel')}
              onClick={() => setOpenId(null)}
            >
              <OrbitaIcon name="close" />
            </button>
          </div>
          <div className="chain">
            <div className="chain-step">
              <span className="chain-dot">
                <OrbitaIcon name="cpu" />
              </span>
              <div>
                <strong>{t('connections.page.orbita.thisComputer')}</strong>
                <small>
                  {[
                    appOf(detail),
                    `${detail.metadata.sourceIP}:${detail.metadata.sourcePort}`,
                  ]
                    .filter(Boolean)
                    .join(' — ')}
                </small>
              </div>
            </div>
            <div className="chain-step">
              <span className="chain-dot">
                <OrbitaIcon name="shield" />
              </span>
              <div>
                <strong>Abysse</strong>
                <small>
                  {t('connections.page.orbita.rule', {
                    rule: detail.rulePayload
                      ? `${detail.rule} (${detail.rulePayload})`
                      : detail.rule,
                  })}
                </small>
              </div>
            </div>
            <div className="chain-step">
              <span className="chain-dot">
                <OrbitaIcon name="globe" />
              </span>
              <div>
                <strong>
                  {detailCountry && <Flag code={detailCountry} size="xs" />}
                  {nodeOf(detail) ? route(nodeOf(detail)) : '—'}
                </strong>
                <small>
                  {detail.chains
                    .slice(1)
                    .reverse()
                    .map(withoutFlag)
                    .join(' → ')}
                </small>
              </div>
            </div>
            <div className="chain-step">
              <span className="chain-dot">
                <OrbitaIcon name="external" />
              </span>
              <div>
                <strong>{hostOf(detail)}</strong>
                <small>
                  {t('connections.page.orbita.port', {
                    port: detail.metadata.destinationPort,
                  })}
                </small>
              </div>
            </div>
          </div>
          <dl className="kv">
            {!closed && (
              <>
                <dt>{t('connections.components.fields.dlSpeed')}</dt>
                <dd>
                  <Rate value={detail.curDownload ?? 0} idle={idle} />
                </dd>
                <dt>{t('connections.components.fields.ulSpeed')}</dt>
                <dd>
                  <Rate value={detail.curUpload ?? 0} idle={idle} />
                </dd>
              </>
            )}
            <dt>{t('shared.labels.downloaded')}</dt>
            <dd>{bytes(detail.download)}</dd>
            <dt>{t('shared.labels.uploaded')}</dt>
            <dd>{bytes(detail.upload)}</dd>
            <dt>
              {t(
                closed
                  ? 'connections.page.orbita.started'
                  : 'connections.page.orbita.duration',
              )}
            </dt>
            <dd>{timeOf(detail)}</dd>
            <dt>{t('connections.page.orbita.network')}</dt>
            <dd>
              {detail.metadata.network} · {detail.metadata.type}
            </dd>
            {detail.metadata.destinationIP && (
              <>
                <dt>{t('connections.components.fields.destination')}</dt>
                <dd>{detail.metadata.destinationIP}</dd>
              </>
            )}
          </dl>
          <div className="drawer-foot">
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => void copyHost(detail)}
            >
              <OrbitaIcon name="copy" />
              {t('connections.components.actions.copyHost')}
            </button>
            {!closed && (
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => void closeOne(detail.id)}
              >
                {t('connections.components.actions.closeConnection')}
              </button>
            )}
          </div>
        </aside>
      )}
    </section>
  )
}
export default ConnectionsPage
