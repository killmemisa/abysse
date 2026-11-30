import { lazy, Suspense, useEffect, useState } from 'react'
import { Link } from 'react-router'

import {
  currentServerName,
  primaryServerGroup,
  serverGroups,
} from '@/components/abysse/server-model'
import { useToolText } from '@/components/home/tool-format'
import { ToolHead } from '@/components/home/tool-head'
import { OrbitaIcon } from '@/components/profile/orbita-icon'
import { isMode } from '@/components/proxy/proxy-modes'
import { useClash } from '@/hooks/use-clash'
import { useConnectionSummaryData } from '@/hooks/use-connection-data'
import { useDisplayedMixedPort } from '@/hooks/use-displayed-mixed-port'
import { useMemoryData } from '@/hooks/use-memory-data'
import { useServiceInstaller } from '@/hooks/use-service-installer'
import { useSystemProxyState } from '@/hooks/use-system-proxy-state'
import { useAppUptime, useSystemState } from '@/hooks/use-system-state'
import { useTrafficData } from '@/hooks/use-traffic-data'
import { useVerge } from '@/hooks/use-verge'
import { useVisibility } from '@/hooks/use-visibility'
import {
  useClashConfigData,
  useProxiesData,
  useRulesData,
  useSystemData,
} from '@/providers/app-data-context'
import { emitTestAll } from '@/services/bus'
import { getSystemInfo, openLogsDir } from '@/services/cmds'
import parseTraffic, { perSecond } from '@/utils/parse-traffic'
import { version as appVersion } from '@root/package.json'

import { navigationItems } from './_navigation-meta'

const preloadSites = () => import('@/components/home/diag-sites')
const DiagSites = lazy(() =>
  preloadSites().then((module) => ({ default: module.DiagSites })),
)

// Bootstrap fetches the site list's code early so the page opens complete.
// eslint-disable-next-line react-refresh/only-export-components
export const preloadHomePageCards = () => preloadSites().catch(() => {})

const bytes = (value?: number) => parseTraffic(value ?? 0).join(' ')
const pad = (value: number) => String(value).padStart(2, '0')
const clock = (ms: number) => {
  const total = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(total / 3600)}:${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}`
}

/** Diagnostics: the mockup's diag sheet as a page. The exit address lives in Region check. */
const DiagnosticsPage = () => {
  const { t, count, route } = useToolText()
  const { verge } = useVerge()
  const visible = useVisibility()
  const { runState, isAdminMode, isSidecarMode, mutateSystemState } =
    useSystemState()
  const { indicator } = useSystemProxyState()
  const { clashConfig } = useClashConfigData()
  const { proxyView } = useProxiesData()
  const { rules } = useRulesData()
  const { systemProxyAddress } = useSystemData()
  const { version: coreVersion, clash: runtime } = useClash()
  const mixedPort = useDisplayedMixedPort()
  const uptime = useAppUptime()
  const { installServiceAndRestartCore } = useServiceInstaller()
  const {
    response: { data: traffic },
  } = useTrafficData({ enabled: visible })
  const {
    response: { data: memory },
  } = useMemoryData({ enabled: visible })
  const {
    response: { data: summary },
  } = useConnectionSummaryData({ enabled: visible })
  const [osInfo, setOsInfo] = useState('')
  const [installing, setInstalling] = useState(false)

  useEffect(() => {
    getSystemInfo()
      .then((info) => {
        const name = info.system_name
        let version = info.system_version
        if (name && version.toLowerCase().startsWith(name.toLowerCase()))
          version = version.substring(name.length).trim()
        setOsInfo(`${name} ${version}`.trim())
      })
      .catch(console.error)
  }, [])

  const coreRunning = runState.mode !== 'NotRunning'
  const rawMode = clashConfig?.mode?.toLowerCase()
  const mode = isMode(rawMode) ? rawMode : 'rule'
  const connected =
    coreRunning &&
    (indicator ||
      !!(
        verge?.enable_tun_mode &&
        runState.tunCapable &&
        clashConfig?.tun?.enable
      ))
  const primary = proxyView
    ? mode === 'global'
      ? (proxyView.global ?? undefined)
      : primaryServerGroup(serverGroups(proxyView, mode))
    : undefined
  const server = proxyView ? currentServerName(proxyView, primary) : ''
  const connection = !coreRunning
    ? t('tools.diagnostics.connection.coreDown')
    : connected
      ? server && mode !== 'direct'
        ? t('tools.diagnostics.connection.on', { server: route(server) })
        : t('tools.diagnostics.connection.onPlain')
      : t('tools.diagnostics.connection.off')
  const modeLine = [
    t(`settings.orbita.mode.${mode}`),
    verge?.enable_tun_mode ? t('tools.diagnostics.connection.tun') : '',
    verge?.enable_system_proxy ? t('tools.diagnostics.connection.sysproxy') : '',
  ]
    .filter(Boolean)
    .join(' · ')
  const dns = runtime?.dns
  const dnsLine = !runtime
    ? '—'
    : dns?.enable
      ? [t('tools.diagnostics.connection.dnsCore'), dns['enhanced-mode']]
          .filter(Boolean)
          .join(', ')
      : t('tools.diagnostics.connection.dnsSystem')
  const launch = !coreRunning
    ? t('home.components.systemInfo.badges.notRunning')
    : isAdminMode
      ? isSidecarMode
        ? t('home.components.systemInfo.badges.adminMode')
        : t('home.components.systemInfo.badges.adminServiceMode')
      : isSidecarMode
        ? t('home.components.systemInfo.badges.sidecarMode')
        : t('home.components.systemInfo.badges.serviceMode')

  const install = async () => {
    setInstalling(true)
    try {
      await installServiceAndRestartCore()
      await mutateSystemState()
    } catch {
      // the installer already told the user
    } finally {
      setInstalling(false)
    }
  }

  const title = t('settings.orbita.tools.diagnostics.title')
  return (
    <section
      className="page page-tool page-tool-diagnostics is-scroll is-current"
      aria-label={title}
    >
      <ToolHead title={title} summary={t('tools.diagnostics.summary')}>
        <button type="button" className="btn btn-primary" onClick={emitTestAll}>
          <OrbitaIcon name="bolt" />
          {t('tools.diagnostics.checkSites')}
        </button>
      </ToolHead>

      <section
        className="sgroup glass tool-cq"
        aria-label={t('tools.diagnostics.connection.title')}
      >
        <div className="sgroup-title">
          {t('tools.diagnostics.connection.title')}
        </div>
        <dl className="tool-kv">
          <dt>{t('tools.diagnostics.connection.state')}</dt>
          <dd className={connected ? 'is-ok' : coreRunning ? undefined : 'is-warn'}>
            {connection}
          </dd>
          <dt>{t('tools.diagnostics.connection.mode')}</dt>
          <dd>{modeLine}</dd>
          <dt>{t('tools.diagnostics.connection.dns')}</dt>
          <dd>{dnsLine}</dd>
          <dt>{t('tools.diagnostics.connection.connections')}</dt>
          <dd>{summary?.activeConnectionCount ?? 0}</dd>
          <dt>{t('tools.diagnostics.connection.speed')}</dt>
          <dd>
            ↓ {bytes(traffic?.down)}
            {perSecond()} · ↑ {bytes(traffic?.up)}
            {perSecond()}
          </dd>
          <dt>{t('tools.diagnostics.connection.session')}</dt>
          <dd>
            ↓ {bytes(traffic?.downTotal)} · ↑ {bytes(traffic?.upTotal)}
          </dd>
        </dl>
        <div className="srow-set">
          <div className="srow-set-copy">
            <strong>{t('tools.diagnostics.connection.exit')}</strong>
            <small>{t('tools.diagnostics.connection.exitHint')}</small>
          </div>
          <div className="row-actions">
            <Link
              className="btn btn-ghost btn-sm"
              to={navigationItems.region.path}
            >
              <OrbitaIcon name="globe" />
              {t('region.page.title')}
            </Link>
          </div>
        </div>
      </section>

      <section
        className="sgroup glass tool-cq"
        aria-label={t('tools.diagnostics.core.title')}
      >
        <div className="sgroup-title">{t('tools.diagnostics.core.title')}</div>
        <dl className="tool-kv">
          <dt>{t('tools.diagnostics.core.core')}</dt>
          <dd>{coreVersion}</dd>
          <dt>{t('tools.diagnostics.core.launch')}</dt>
          <dd>
            <span className={coreRunning ? undefined : 'is-warn'}>{launch}</span>
            {isSidecarMode && (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={installing}
                onClick={() => void install()}
              >
                {t('tools.diagnostics.core.installService')}
              </button>
            )}
          </dd>
          <dt>{t('tools.diagnostics.core.port')}</dt>
          <dd>{mixedPort || '—'}</dd>
          <dt>{t('tools.diagnostics.core.sysproxyAddress')}</dt>
          <dd>{systemProxyAddress || '—'}</dd>
          <dt>{t('tools.diagnostics.core.memory')}</dt>
          <dd>{memory?.inuse ? bytes(memory.inuse) : '—'}</dd>
          <dt>{t('tools.diagnostics.core.rules')}</dt>
          <dd>{count('rules', rules.length)}</dd>
          <dt>{t('tools.diagnostics.core.app')}</dt>
          <dd>
            v{appVersion}
            <small>
              {t('tools.diagnostics.core.uptime', { time: clock(uptime) })}
            </small>
          </dd>
          <dt>{t('tools.diagnostics.core.os')}</dt>
          <dd>{osInfo || '—'}</dd>
          <dt>{t('tools.diagnostics.core.autostart')}</dt>
          <dd>
            {(verge?.enable_auto_launch ?? true)
              ? t('shared.statuses.enabled')
              : t('shared.statuses.disabled')}
          </dd>
          <dt>{t('tools.diagnostics.core.logs')}</dt>
          <dd>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => void openLogsDir()}
            >
              <OrbitaIcon name="folder" />
              {t('tools.diagnostics.core.openLogs')}
            </button>
            <Link className="btn btn-ghost btn-sm" to={navigationItems.logs.path}>
              <OrbitaIcon name="logs" />
              {t('tools.diagnostics.core.openLogsPage')}
            </Link>
          </dd>
        </dl>
      </section>

      <Suspense fallback={null}>
        <DiagSites />
      </Suspense>
    </section>
  )
}

export default DiagnosticsPage
