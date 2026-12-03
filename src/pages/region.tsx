import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Navigate, useSearchParams } from 'react-router'

import {
  currentServerName,
  primaryServerGroup,
  serverGroups,
} from '@/components/abysse/server-model'
import { ServiceAccess } from '@/components/home/service-access'
import { countryName, localeOf } from '@/components/orbita/countries'
import { Flag } from '@/components/orbita/flag'
import { OrbitaSelect } from '@/components/orbita/orbita-select'
import { Segmented } from '@/components/orbita/segmented'
import { OrbitaIcon } from '@/components/profile/orbita-icon'
import { useProfiles } from '@/hooks/use-profiles'
import { regionExitsKey } from '@/hooks/use-region-exits'
import { serverLabel, useServerMarks } from '@/hooks/use-server-marks'
import { useSimpleMode } from '@/hooks/use-simple-mode'
import {
  useClashConfigData,
  useProxiesData,
} from '@/providers/app-data-context'
import {
  cancelRegionCheck,
  getRegionCheckTargets,
  runRegionCheck,
  type RegionCheck,
  type RegionReport,
  type RegionRow,
} from '@/services/cmds'
import { showNotice } from '@/services/notice-service'
import { revalidateQuery, useQuery } from '@/services/query-client'

import { navigationItems } from './_navigation-meta'

const GROUPS = ['geoIp', 'platforms', 'cdn', 'availability', 'ai'] as const
const FAMILIES = ['v4', 'v6'] as const
const TABS = ['region', 'services'] as const

/** Access to services was a page of its own; its old links land on the tab. */
export function ServiceAccessLink() {
  return <Navigate to={`${navigationItems.region.path}?tab=services`} replace />
}

function Country({ code, language }: { code: string; language: string }) {
  return (
    <span className="region-country">
      <Flag code={code} />
      <span>{countryName(code, language)}</span>
    </span>
  )
}

const RegionPage = () => {
  const { t, i18n } = useTranslation()
  const language = i18n.resolvedLanguage || 'en'
  const runningMarks = useServerMarks()
  const [searchParams, setSearchParams] = useSearchParams()
  const simple = useSimpleMode()
  // Simple mode hides the service access tab and with it the tabs themselves.
  const asked = searchParams.get('tab') === 'services' ? 'services' : 'region'
  const tab = simple ? 'region' : asked
  useEffect(() => {
    if (simple && asked === 'services') setSearchParams({}, { replace: true })
  }, [simple, asked, setSearchParams])
  const { current, profiles } = useProfiles()
  const { proxyView } = useProxiesData()
  const { clashConfig } = useClashConfigData()
  const { data: targets, refetch } = useQuery({
    queryKey: ['regionCheckTargets'],
    queryFn: getRegionCheckTargets,
    refetchOnWindowFocus: true,
    staleTime: 0,
  })
  const activeUid = targets?.profileUid ?? current?.uid ?? ''
  const nodes = targets?.nodes ?? []
  const checks = targets?.checks ?? []
  const subscriptions = (profiles?.items ?? []).filter(
    (item) => item.type === 'remote' || item.type === 'local',
  )

  const [chosenProfile, setChosenProfile] = useState<string | null>(null)
  const [chosenNode, setChosenNode] = useState<string | null>(null)
  const [running, setRunning] = useState(false)
  const [rows, setRows] = useState<RegionRow[]>([])
  const [report, setReport] = useState<RegionReport | null>(null)

  const profileUid = chosenProfile ?? activeUid
  // Labels belong to the running subscription's servers.
  const serverMarks = profileUid === activeUid ? runningMarks : undefined
  // The server in use is offered first; the user may pick any other one of the subscription.
  const mode = clashConfig?.mode || 'rule'
  const inUse = proxyView
    ? currentServerName(
        proxyView,
        mode === 'global'
          ? (proxyView.global ?? undefined)
          : primaryServerGroup(serverGroups(proxyView, mode)),
      )
    : ''
  const node =
    chosenNode && nodes.includes(chosenNode)
      ? chosenNode
      : nodes.includes(inUse)
        ? inUse
        : (nodes[0] ?? '')
  const blocked =
    profileUid !== activeUid
      ? t('region.stops.notActiveProfile')
      : targets?.unavailable
        ? t(`region.stops.${targets.unavailable}`)
        : !node
          ? t('region.form.noNodes')
          : ''

  const start = async () => {
    setRows([])
    setReport(null)
    setRunning(true)
    try {
      const result = await runRegionCheck({ profileUid, node }, (row) =>
        setRows((list) => [...list, row]),
      )
      setRows(result.rows)
      setReport(result)
      if (!result.stopped) void revalidateQuery(regionExitsKey(profileUid))
    } catch (error) {
      showNotice.error(error)
    } finally {
      setRunning(false)
      void refetch()
    }
  }

  const rowsOf = (service: string) =>
    rows.filter((row) => row.service === service)
  const done = checks.filter((check) =>
    rows.some((row) => row.service === check.service),
  ).length
  const started = running || !!report
  const addresses = FAMILIES.map((family) => ({
    family,
    row: rows.find((row) => row.group === 'exit' && row.family === family),
  }))
  const hasV6 = addresses.some(
    ({ family, row }) => family === 'v6' && row?.verdict === 'established',
  )

  const detail = (row: RegionRow) =>
    [
      row.reason ? t(`region.reasons.${row.reason}`) : '',
      row.httpStatus ? `HTTP ${row.httpStatus}` : '',
    ]
      .filter(Boolean)
      .join(' · ')

  // What a check found: a country, an edge with its place, or whether the service works.
  const outcome = (row: RegionRow) => {
    if (row.verdict === 'established' && row.country)
      return (
        <>
          <Country code={row.country} language={language} />
          {row.value && <small className="region-value">{row.value}</small>}
        </>
      )
    return (
      <span className="region-verdict-text">
        {t(`region.verdicts.${row.verdict}`)}
      </span>
    )
  }

  const placeholder = () => (
    <span className="region-verdict-text">
      {running ? t('region.verdicts.pending') : t('region.verdicts.skipped')}
    </span>
  )

  const geoIpRow = (check: RegionCheck) => {
    const found = rowsOf(check.service)
    // Cloudflare and lookups without an address give a row without a family.
    const forFamily = (family: (typeof FAMILIES)[number]) =>
      found.find((row) => row.family === family) ??
      (family === 'v4' ? found.find((row) => !row.family) : undefined)
    return (
      <div
        className="trow region-row"
        role="row"
        key={check.service}
        data-service={check.service}
        data-verdict={
          found.length ? (forFamily('v4') ?? found[0]).verdict : 'pending'
        }
      >
        <span className="cell region-service" role="cell">
          {check.name}
        </span>
        {FAMILIES.map((family) => {
          const row = forFamily(family)
          return (
            <span
              className="cell region-outcome"
              role="cell"
              key={family}
              data-verdict={row?.verdict ?? 'pending'}
            >
              {row ? (
                <>
                  {outcome(row)}
                  {row.verdict !== 'established' && detail(row) && (
                    <small className="region-detail">{detail(row)}</small>
                  )}
                </>
              ) : found.length ? (
                <span className="region-verdict-text">—</span>
              ) : (
                placeholder()
              )}
            </span>
          )
        })}
      </div>
    )
  }

  const serviceRow = (check: RegionCheck) => {
    const row = rowsOf(check.service)[0]
    const note =
      row && row.verdict !== 'established' && row.country
        ? t('region.notes.byCountry', {
            country: countryName(row.country, language),
          })
        : ''
    return (
      <div
        className="trow region-row"
        role="row"
        key={check.service}
        data-service={check.service}
        data-verdict={row?.verdict ?? 'pending'}
      >
        <span className="cell region-service" role="cell">
          {check.name}
        </span>
        <span
          className="cell region-outcome"
          role="cell"
          data-verdict={row?.verdict ?? 'pending'}
        >
          {row ? outcome(row) : placeholder()}
        </span>
        <span className="cell region-detail" role="cell">
          {row ? [note, detail(row)].filter(Boolean).join(' · ') : ''}
        </span>
      </div>
    )
  }

  const summary = report?.summary

  // «Доступ к сервисам» lives here as the second tab: what sites see, then what opens.
  const head = (
    <>
      <header className="page-head">
        <div>
          <h2>{t('region.page.title')}</h2>
          <p>
            {tab === 'services'
              ? t('tools.unlock.summary')
              : t('region.page.summary')}
          </p>
        </div>
      </header>
      {!simple && (
        <Segmented
          className="tabs"
          label={t('region.tabs.label')}
          value={tab}
          options={TABS.map((value) => ({
            value,
            label: t(`region.tabs.${value}`),
          }))}
          onChange={(value) =>
            setSearchParams(value === 'services' ? { tab: value } : {}, {
              replace: true,
            })
          }
        />
      )}
    </>
  )

  if (tab === 'services')
    return (
      <section
        className="page page-region is-current"
        aria-label={t('region.page.title')}
      >
        {head}
        <ServiceAccess />
      </section>
    )

  return (
    <section
      className="page page-region is-current"
      aria-label={t('region.page.title')}
    >
      {head}
      <div className="sgroup glass region-form">
        <div className="srow-set">
          <div className="srow-set-copy">
            <strong>{t('region.form.profile')}</strong>
            <small>{t('region.form.profileHint')}</small>
          </div>
          <OrbitaSelect
            label={t('region.form.profile')}
            value={profileUid}
            disabled={running}
            options={subscriptions.map((item) => ({
              value: item.uid ?? '',
              label: item.name || item.uid || '',
            }))}
            onChange={setChosenProfile}
          />
        </div>
        <div className="srow-set">
          <div className="srow-set-copy">
            <strong>{t('region.form.node')}</strong>
            <small>{t('region.form.nodeHint')}</small>
          </div>
          <OrbitaSelect
            label={t('region.form.node')}
            value={node}
            disabled={running || !nodes.length || profileUid !== activeUid}
            options={nodes.map((name) => ({
              value: name,
              label: serverLabel(name, language, serverMarks),
            }))}
            onChange={setChosenNode}
          />
        </div>
        <div className="srow-set">
          <div className="srow-set-copy">
            <small role="status" className={blocked ? 'is-warn' : undefined}>
              {blocked ||
                (running
                  ? t('region.form.running')
                  : t('region.form.ready', { count: checks.length }))}
            </small>
          </div>
          <div className="row-actions">
            {running ? (
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => void cancelRegionCheck()}
              >
                {t('region.form.cancel')}
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-primary"
                disabled={!!blocked}
                onClick={() => void start()}
              >
                {t('region.form.run')}
              </button>
            )}
          </div>
        </div>
      </div>

      {!started ? (
        <div className="table glass region-table">
          <div className="empty">
            <OrbitaIcon name="globe" />
            <strong>{t('region.result.emptyTitle')}</strong>
            <span>{t('region.result.emptyHint')}</span>
          </div>
        </div>
      ) : (
        <>
          <div
            className={`sgroup glass region-summary${report?.stopped ? ' is-unconfirmed' : ''}`}
          >
            <div className="region-headline">
              {summary ? (
                <>
                  <Flag code={summary.country} />
                  <div>
                    <strong>
                      {t('region.result.seen', {
                        country: countryName(summary.country, language),
                      })}
                    </strong>
                    <small>
                      {t('region.result.agreeing', {
                        agreeing: summary.agreeing,
                        total: summary.total,
                      })}
                    </small>
                  </div>
                </>
              ) : (
                <div>
                  <strong>
                    {running
                      ? t('region.result.progress', {
                          done,
                          total: checks.length,
                        })
                      : report?.stopped
                        ? t('region.result.noVerdict')
                        : t('region.result.noCountry')}
                  </strong>
                </div>
              )}
            </div>
            {running && (
              <div
                className="region-progress"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={checks.length}
                aria-valuenow={done}
              >
                <span
                  style={{
                    width: `${checks.length ? (done / checks.length) * 100 : 0}%`,
                  }}
                />
              </div>
            )}
            <dl className="region-addresses">
              {addresses.map(({ family, row }) => (
                <div key={family}>
                  <dt>{t(`region.family.${family}`)}</dt>
                  <dd data-verdict={row?.verdict ?? 'pending'}>
                    {row?.value ??
                      (row?.reason
                        ? t(`region.reasons.${row.reason}`)
                        : running
                          ? t('region.verdicts.pending')
                          : '—')}
                  </dd>
                </div>
              ))}
            </dl>
            {report && (
              <div
                className={`region-foot${report.stopped ? ' is-warn' : ''}`}
                role="status"
              >
                <strong>
                  {t('region.result.checked', {
                    node: serverLabel(report.node, language, serverMarks),
                    time: new Date(report.finishedAt).toLocaleString(
                      localeOf(language),
                    ),
                  })}
                </strong>
                <span>
                  {report.stopped
                    ? t('region.result.unconfirmed', {
                        reason: t(`region.stops.${report.stopped}`),
                      })
                    : report.evidence
                      ? t(`region.evidence.${report.evidence}`)
                      : ''}
                </span>
              </div>
            )}
          </div>

          {GROUPS.map((group) => {
            const listed = checks.filter((check) => check.group === group)
            if (!listed.length) return null
            const answered = listed.filter((check) =>
              rows.some((row) => row.service === check.service),
            ).length
            return (
              <section
                className={`table glass region-table region-group${report?.stopped ? ' is-unconfirmed' : ''}`}
                role="table"
                aria-label={t(`region.groups.${group}`)}
                key={group}
                data-group={group}
              >
                <header className="region-group-head">
                  <strong>{t(`region.groups.${group}`)}</strong>
                  <small>{t(`region.groupHints.${group}`)}</small>
                  <span className="region-count">
                    {answered}/{listed.length}
                  </span>
                </header>
                <div className="trow thead" role="row">
                  <span className="th" role="columnheader">
                    {t('region.columns.service')}
                  </span>
                  {group === 'geoIp' ? (
                    <>
                      <span className="th" role="columnheader">
                        IPv4
                      </span>
                      <span className="th" role="columnheader">
                        {hasV6 ? 'IPv6' : t('region.columns.noV6')}
                      </span>
                    </>
                  ) : (
                    <>
                      <span className="th" role="columnheader">
                        {t('region.columns.result')}
                      </span>
                      <span className="th" role="columnheader">
                        {t('region.columns.details')}
                      </span>
                    </>
                  )}
                </div>
                <div className="tbody" role="rowgroup">
                  {listed.map((check) =>
                    group === 'geoIp' ? geoIpRow(check) : serviceRow(check),
                  )}
                </div>
              </section>
            )
          })}
        </>
      )}
    </section>
  )
}

export default RegionPage
