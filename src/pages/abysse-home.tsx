import {
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router'
import {
  closeConnection,
  getConnections,
  selectNodeForGroup,
} from 'tauri-plugin-mihomo-api'

import {
  currentServerName,
  planServerSelection,
  primaryServerGroup,
  serverGroups,
  serverProtocol,
  visibleServerMembers,
} from '@/components/abysse/server-model'
import { SubscriptionDialog } from '@/components/abysse/subscription-dialog'
import {
  countryPoint,
  declaredCountry,
} from '@/components/orbita/countries'
import { globeLabel } from '@/components/orbita/home/globe-label'
import {
  OrbitaHomeView,
  type HomeProblem,
} from '@/components/orbita/home/home-view'
import { InterruptedProtection } from '@/components/orbita/home/interrupted-protection'
import { liveRoutes } from '@/components/orbita/home/live-routes'
import { NetworkCard } from '@/components/orbita/home/network-card'
import {
  serverTarget,
  useServerCheck,
} from '@/components/orbita/home/server-check'
import { revertServer } from '@/components/orbita/home/server-edit'
import {
  OrbitaServerPicker,
  type ServerRow,
} from '@/components/orbita/home/server-picker'
import { ServerSettingsDialog } from '@/components/orbita/home/server-settings'
import {
  forgetConnectionStart,
  learnConnectionStart,
  observeConnection,
  useConnectedSince,
} from '@/components/orbita/home/session'
import { useGlobe, type GlobeMarker } from '@/components/orbita/home/use-globe'
import type {
  SceneArc,
  SceneConnection,
} from '@/components/orbita/scene/engine'
import { useOrbitaScene } from '@/components/orbita/scene/scene-context'
import { useOrbitaShell } from '@/components/orbita/shell'
import { useConnectionData } from '@/hooks/use-connection-data'
import { useGlobeOrigin } from '@/hooks/use-globe-origin'
import { useExitNetwork, useLocalRefresh } from '@/hooks/use-network-info'
import { useProfiles } from '@/hooks/use-profiles'
import { useRegionExits } from '@/hooks/use-region-exits'
import { useServerAdvanced } from '@/hooks/use-server-advanced'
import { useServerDescriptions } from '@/hooks/use-server-descriptions'
import { serverLabel, useServerMarks } from '@/hooks/use-server-marks'
import { useSystemProxyState } from '@/hooks/use-system-proxy-state'
import { useSystemState } from '@/hooks/use-system-state'
import { useTrafficData } from '@/hooks/use-traffic-data'
import { useVerge } from '@/hooks/use-verge'
import { useVisibility } from '@/hooks/use-visibility'
import {
  useAppRefreshers,
  useClashConfigData,
  useProxiesData,
} from '@/providers/app-data-context'
import { ABYSSE_PING_URL } from '@/services/abysse-ping'
import {
  recordSelectedNode,
  restartCore,
  syncTrayProxySelection,
} from '@/services/cmds'
import delayManager from '@/services/delay'
import { reportFrontendError } from '@/services/frontend-diagnostics'
import { requestService } from '@/services/service-request'
import {
  settleCoreInterruption,
  useLastCoreInterruption,
} from '@/store/core-interruption'
import { isInteractableMember, resolveMember } from '@/types/proxy-view'
import { classifyDelay } from '@/utils/delay'

import { navigationItems } from './_navigation-meta'

type InfoCard = 'origin' | 'server'
/** Time to move the pointer from a label onto its card. */
const CARD_CLOSE_MS = 220

export default function AbysseHome() {
  const { t, i18n } = useTranslation()
  const language = i18n.resolvedLanguage || 'en'
  const navigate = useNavigate()
  const engine = useOrbitaScene()
  const shell = useOrbitaShell()
  const { verge, patchVerge, mutateVerge } = useVerge()
  const { current, profiles, error: profilesError } = useProfiles()
  const visible = useVisibility()
  const {
    response: { data: traffic },
  } = useTrafficData({ enabled: visible })
  const { runState, isLoading } = useSystemState()
  const { indicator } = useSystemProxyState()
  const { proxyView, isProxyViewPending, isProxyViewError } = useProxiesData()
  const { clashConfig } = useClashConfigData()
  const descriptions = useServerDescriptions()
  const marks = useServerMarks()
  const advanced = useServerAdvanced()
  const labelOf = (name: string) => serverLabel(name, language, marks)
  const { refreshProxy, refreshAll } = useAppRefreshers()
  const incident = useLastCoreInterruption()
  const connectedSince = useConnectedSince()
  const sectionRef = useRef<HTMLElement>(null)
  const cardRef = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [found, setFound] = useState<string | null>(null)
  // The server row under the pointer or the keys: the globe label names it.
  const [hoverRow, setHoverRow] = useState<ServerRow | null>(null)
  const [openedAt, setOpenedAt] = useState(0)
  const [subscriptionOpen, setSubscriptionOpen] = useState(false)
  const [pending, setPending] = useState(false)
  const [selecting, setSelecting] = useState(false)
  const [testing, setTesting] = useState(false)
  const [error, setError] = useState('')
  const [pickerError, setPickerError] = useState('')
  const [info, setInfo] = useState<InfoCard | null>(null)
  // The server whose settings are open; it stays for the dialog's closing fade.
  const [settings, setSettings] = useState<{ name: string; label: string } | null>(
    null,
  )
  const [settingsOpen, setSettingsOpen] = useState(false)
  const infoTimerRef = useRef(0)
  const busyRef = useRef(false)
  const [, updateDelays] = useReducer((value: number) => value + 1, 0)
  const mode = clashConfig?.mode || 'rule'
  const groups = proxyView ? serverGroups(proxyView, mode) : []
  const primary =
    mode === 'global'
      ? (proxyView?.global ?? undefined)
      : primaryServerGroup(groups)
  const autoCheckRef = useRef({ proxyView, primary, verge })
  autoCheckRef.current = { proxyView, primary, verge }
  useEffect(() => {
    if (
      verge?.abysse_ping ||
      !verge?.enable_auto_delay_detection ||
      clashConfig?.mode === 'direct'
    )
      return
    let disposed = false
    let timer: ReturnType<typeof setTimeout>
    const check = async () => {
      const {
        proxyView: view,
        primary: root,
        verge: config,
      } = autoCheckRef.current
      if (disposed || delayManager.abysseEnabled) return
      try {
        if (view && root) {
          let group = root
          const visited = new Set<string>()
          while (group.now && !visited.has(group.name)) {
            visited.add(group.name)
            const ref = group.members.find(
              (member) => member.name === group.now,
            )
            if (!ref) break
            const member = resolveMember(view, ref)
            if (member.kind === 'group') {
              group = member.group
              continue
            }
            if (
              member.kind === 'node' &&
              ![
                'DIRECT',
                'REJECT',
                'REJECT-DROP',
                'PASS',
                'COMPATIBLE',
              ].includes(member.ref.name)
            ) {
              delayManager.setUrl(
                group.name,
                group.testUrl ||
                  config?.default_latency_test ||
                  'http://cp.cloudflare.com/generate_204',
              )
              await delayManager.checkDelay(
                member,
                group.name,
                config?.default_latency_timeout || 10000,
              )
            }
            break
          }
        }
      } finally {
        if (!disposed)
          timer = setTimeout(
            () => void check(),
            Math.max(1, config?.auto_delay_detection_interval_minutes || 5) *
              60000,
          )
      }
    }
    timer = setTimeout(() => void check(), 100)
    return () => {
      disposed = true
      clearTimeout(timer)
    }
  }, [
    verge?.abysse_ping,
    verge?.enable_auto_delay_detection,
    clashConfig?.mode,
    primary?.name,
    primary?.now,
  ])
  const groupKey = JSON.stringify(groups.map((group) => group.name))
  useEffect(() => {
    const names: string[] = JSON.parse(groupKey)
    const stops = names.map((name) =>
      delayManager.addGroupListener(name, updateDelays),
    )
    return () => {
      stops.forEach((stop) => stop())
    }
  }, [groupKey])
  const requested = !!(
    verge?.enable_tun_mode ||
    verge?.enable_system_proxy ||
    indicator
  )
  // The tunnel or the system proxy is up. That alone says nothing about the server.
  const tunnelUp =
    runState.mode !== 'NotRunning' &&
    (indicator ||
      !!(
        verge?.enable_tun_mode &&
        runState.tunCapable &&
        clashConfig?.tun?.enable
      ))
  // Carried by the system proxy alone: only programs that follow the system setting use it.
  const proxyOnly =
    tunnelUp && indicator && !(verge?.enable_tun_mode && clashConfig?.tun?.enable)
  const loading = !verge || isLoading || !profiles
  const working = pending || runState.opInFlight
  // What is observed: a wanted connection whose core is not running is not "connecting".
  const interrupted =
    !!incident && requested && !working && runState.mode === 'NotRunning'
  // In direct mode traffic leaves directly by the user's choice, and a note says so.
  const verifying = tunnelUp && !working && mode !== 'direct'
  // A test address typed without its scheme would leave the check unanswered forever.
  const testUrl =
    [primary?.testUrl, verge?.default_latency_test?.trim()].find(
      (url) => !!url && /^https?:\/\/\S+$/i.test(url),
    ) ?? ABYSSE_PING_URL
  const target = current ? serverTarget(proxyView, primary, testUrl) : null
  const check = useServerCheck(target, verifying && !!target, visible)
  // Connected means the selected server answered through the core.
  const connected =
    tunnelUp &&
    (mode === 'direct' || (!!target && check.state === 'reachable'))
  const problem: HomeProblem | null =
    !verifying || !proxyView
      ? null
      : !current
        ? 'noSubscription'
        : !target
          ? 'noServer'
          : check.state === 'unreachable'
            ? check.failure
            : null
  const phase: SceneConnection = working
    ? requested
      ? 'disconnecting'
      : 'connecting'
    : connected
      ? 'on'
      : problem === 'noSubscription' || problem === 'noServer'
        ? 'off'
        : requested && runState.mode !== 'NotRunning'
          ? 'connecting'
          : 'off'
  // Exit countries are drawn only for traffic the running core reports.
  const {
    response: { data: connectionData },
  } = useConnectionData({ enabled: visible && connected })
  const measuredExits = useRegionExits(current?.uid)
  const live = useMemo(
    () =>
      connected
        ? liveRoutes(connectionData?.activeConnections ?? [], (node) => {
            // A country the region check measured for this node outranks the declared one.
            const exit = measuredExits?.find((item) => item.node === node)
            if (exit && countryPoint(exit.country))
              return { code: exit.country, source: 'measured' }
            const code = declaredCountry(node)
            return code ? { code, source: 'declared' } : null
          })
        : { routes: [], unknown: 0 },
    [connected, connectionData, measuredExits],
  )
  useEffect(() => {
    if (loading) return
    observeConnection(connected)
  }, [connected, loading])
  // The session counts from the backend's start of the connection, asked again whenever
  // the tunnel or the system proxy comes up or the core starts anew.
  useEffect(() => {
    if (tunnelUp) void learnConnectionStart()
    else forgetConnectionStart()
  }, [tunnelUp, runState.mode])
  useEffect(() => {
    if (runState.mode !== 'NotRunning') settleCoreInterruption()
  }, [runState.mode])

  // What the button turns on is a setting; turning off ends both ways in.
  const viaSystemProxy = verge?.abysse_main_switch === 'system_proxy'
  const toggle = async () => {
    if (busyRef.current) return
    setError('')
    if (!requested && viaSystemProxy && runState.mode === 'NotRunning') {
      // The port a system proxy would announce has nothing behind it.
      setError(t('settings.feedback.errors.sysproxy.coreNotReady'))
      return
    }
    if (!requested && !viaSystemProxy && !runState.tunCapable) {
      requestService({
        reason: 'tunNeedsService',
        restore: { enable_tun_mode: true, enable_system_proxy: false },
      })
      return
    }
    busyRef.current = true
    setPending(true)
    try {
      // The wanted mode is still saved: an interrupted connection needs its core back, and
      // toggling the mode here would turn the tunnel off under a button that says "Connect".
      if (interrupted) await restartCore()
      else
        await patchVerge({
          enable_tun_mode: !requested && !viaSystemProxy,
          enable_system_proxy: !requested && viaSystemProxy,
        })
      await refreshAll()
    } catch (err) {
      reportFrontendError('window', err, 'Home connection toggle failed')
      setError(t('home.abysse.connectionError'))
      mutateVerge()
    } finally {
      busyRef.current = false
      setPending(false)
    }
  }

  const closePicker = () => {
    setOpen(false)
    setFound(null)
    setHoverRow(null)
    shell.setShot(null)
  }
  const select = async (name: string, row: ServerRow) => {
    if (busyRef.current || !proxyView || !primary) return
    const target = groups.find((group) => group.name === name)
    if (!target) return
    const plan = planServerSelection(proxyView, primary, target, row.name)
    if (!plan.length) return
    busyRef.current = true
    setSelecting(true)
    setPickerError('')
    let chosen = false
    try {
      const previous = new Set<string>()
      for (const step of plan) {
        const group = groups.find((candidate) => candidate.name === step.group)
        // URLTest/Fallback needs an explicit selection to pin even its current node.
        if (
          group?.now === step.member &&
          group.type.toLowerCase() === 'selector'
        )
          continue
        await selectNodeForGroup(step.group, step.member)
        if (group?.now) previous.add(group.now)
        await recordSelectedNode(step.group, step.member)
      }
      if (verge?.auto_close_connection && previous.size) {
        const { connections } = await getConnections()
        await Promise.allSettled(
          (connections || [])
            .filter((connection) =>
              connection.chains.some((chain) => previous.has(chain)),
            )
            .map((connection) => closeConnection(connection.id)),
        )
      }
      await syncTrayProxySelection()
      closePicker()
      chosen = true
    } catch (err) {
      reportFrontendError('window', err, 'Home server selection failed')
      setPickerError(t('home.abysse.selectionError'))
    } finally {
      await refreshProxy().catch(() => {})
      busyRef.current = false
      setSelecting(false)
    }
    // Choosing a server while disconnected is asking for the connection.
    if (chosen && !requested) void toggle()
  }

  const test = async () => {
    if (
      testing ||
      !proxyView ||
      (verge?.abysse_ping && !delayManager.canStartPing)
    )
      return
    setTesting(true)
    setPickerError('')
    try {
      delayManager.setProxyView(proxyView)
      const checks = groups.map((group) => {
        delayManager.setUrl(
          group.name,
          group.testUrl ||
            verge?.default_latency_test ||
            'http://cp.cloudflare.com/generate_204',
        )
        const members = visibleServerMembers(group)
          .map((ref) => resolveMember(proxyView, ref))
          .filter(isInteractableMember)
        return { group: group.name, members }
      })
      await delayManager.checkGroupsDelay(
        checks,
        verge?.default_latency_timeout || 10000,
      )
    } catch (err) {
      reportFrontendError('window', err, 'Home latency check failed')
      setPickerError(t('home.abysse.delayError'))
    } finally {
      setTesting(false)
    }
  }

  // One row of the list: a server, or the servers of a nested group, as the whole check would.
  const testRow = async (name: string, row: ServerRow) => {
    const group = groups.find((candidate) => candidate.name === name)
    if (!proxyView || !group) return
    // By name: the list may have been rebuilt while the menu was open.
    const ref = visibleServerMembers(group).find(
      (candidate) => candidate.name === row.name,
    )
    const member = ref ? resolveMember(proxyView, ref) : null
    if (!member || !isInteractableMember(member)) return
    setPickerError('')
    try {
      delayManager.setProxyView(proxyView)
      delayManager.setUrl(
        group.name,
        group.testUrl ||
          verge?.default_latency_test ||
          'http://cp.cloudflare.com/generate_204',
      )
      const limit = verge?.default_latency_timeout || 10000
      if (member.kind === 'node')
        await delayManager.checkDelay(member, group.name, limit, true)
      else
        await delayManager.checkGroupsDelay(
          [{ group: group.name, members: [member] }],
          limit,
        )
    } catch (err) {
      reportFrontendError('window', err, 'Home latency check failed')
      setPickerError(t('home.abysse.delayError'))
    }
  }
  const revert = (row: ServerRow) => {
    if (!current?.uid) return
    void revertServer(current.uid, row.name, {
      done: t('home.abysse.serverSettings.reverted'),
      busy: t('home.abysse.serverSettings.errors.busy'),
      rejected: (message) =>
        t('home.abysse.serverSettings.errors.coreRejected', { message }),
    })
  }

  const timeout = verge?.abysse_ping
    ? 8000
    : verge?.default_latency_timeout || 10000
  const sections = proxyView
    ? groups.map((group) => ({
        name: group.name,
        current: currentServerName(proxyView, group),
        currentLabel: labelOf(currentServerName(proxyView, group)),
        selected: group.now || '',
        rows: visibleServerMembers(group).map((ref, index): ServerRow => {
          const member = resolveMember(proxyView, ref)
          // A provider's node is not the running config's server of that name.
          const provided =
            member.kind === 'node' && member.node.source.kind === 'provider'
          const mark = provided ? undefined : marks?.[ref.name]
          return {
            key: `${group.name}:${index}`,
            name: ref.name,
            label: serverLabel(ref.name, language, provided ? undefined : marks),
            labelled: !!mark?.label,
            edited: !!mark?.edited,
            group: member.kind === 'group',
            provided,
            code: declaredCountry(ref.name),
            description: descriptions?.[ref.name],
            protocol: serverProtocol(member),
            delay: delayManager.getDelayFix(member, group.name),
            updatedAt: delayManager.getDelayUpdate(member, group.name)
              ?.updatedAt,
            available: isInteractableMember(member),
          }
        }),
      }))
    : []
  const measured = (row: ServerRow) =>
    classifyDelay(row.delay, timeout) === 'measured' ? row.delay : null
  const serverName = proxyView ? currentServerName(proxyView, primary) : ''
  const serverRow = sections
    .flatMap((section) => section.rows)
    .find((row) => row.name === serverName)
  const server = serverName
    ? {
        name: serverName,
        label: labelOf(serverName),
        code: declaredCountry(serverName),
        delay: serverRow ? measured(serverRow) : null,
        description: descriptions?.[serverName],
      }
    : null
  // The globe shows the countries the subscription declares for the servers on offer.
  const offered =
    sections.find((section) => section.name === primary?.name)?.rows ?? []
  const markers: GlobeMarker[] = []
  for (const row of offered) {
    const point = row.available ? countryPoint(row.code) : null
    if (!point) continue
    const delay = measured(row)
    const marker = markers.find((item) => item.code === point.code)
    if (!marker) markers.push({ ...point, count: 1, best: delay })
    else {
      marker.count += 1
      if (delay !== null && (marker.best === null || delay < marker.best))
        marker.best = delay
    }
  }
  for (const route of live.routes) {
    const point = countryPoint(route.code)
    if (!point) continue
    const marker = markers.find((item) => item.code === route.code)
    if (marker) marker.live = route
    else markers.push({ ...point, count: 0, best: null, live: route })
  }
  const markerKey = markers.map((marker) => marker.code).join(',')
  // The user's own address is asked once, after a subscription has been added.
  const { origin, local } = useGlobeOrigin(
    verge?.abysse_globe_country,
    language,
    !!current,
  )
  const localRefresh = useLocalRefresh(language)
  // Asked through the server while connected, so its card opens with the answer.
  const exit = useExitNetwork(
    current?.uid ?? undefined,
    serverName || undefined,
    language,
    phase === 'on',
  )
  const serverPoint = countryPoint(server?.code)
  const bestRow = (code: string) =>
    offered
      .filter((row) => row.code === code && row.available)
      .sort(
        (a, b) => (measured(a) ?? Infinity) - (measured(b) ?? Infinity),
      )[0]

  const openPicker = () => {
    setPickerError('')
    setOpenedAt(Date.now())
    setOpen(true)
    shell.setShot('picker')
    void refreshProxy()
  }
  const globe = useGlobe({
    engine,
    sectionRef,
    markers,
    origin,
    server: serverPoint,
    routed: phase !== 'off' && !!current,
    picking: open,
    onFind: (code) => setFound(bestRow(code)?.key ?? null),
    onConfirm: (code) => {
      const row = bestRow(code)
      if (row && primary) void select(primary.name, row)
    },
  })
  useEffect(() => {
    engine?.setOrigin(origin)
  }, [engine, origin])
  // The marker list is rebuilt on every render; the engine needs it when its countries change.
  const markersRef = useRef(markers)
  useEffect(() => {
    markersRef.current = markers
  })
  useEffect(() => {
    engine?.setServers(markersRef.current)
  }, [engine, markerKey])
  const serverCode = serverPoint?.code ?? null
  useEffect(() => {
    engine?.setServer(current ? countryPoint(serverCode) : null, {
      animate: true,
    })
  }, [engine, serverCode, current])
  useEffect(() => {
    engine?.setConnection(phase)
  }, [engine, phase])
  // The selected server has the main route; other exit countries in use get a route each.
  const routeKey = live.routes
    .map((route) => route.code)
    .filter((code) => code !== serverCode)
    .join(',')
  const arcsRef = useRef(new Map<string, SceneArc>())
  useEffect(() => {
    if (!engine) return
    const arcs = arcsRef.current
    const wanted = new Set(routeKey ? routeKey.split(',') : [])
    for (const [code, arc] of arcs) {
      if (wanted.has(code)) continue
      arcs.delete(code)
      engine.tween(arc, 'alpha', 0, 0.4, undefined, 0, () =>
        engine.removeArc(arc),
      )
    }
    // Routes start at the user's point: without a known place there are none.
    for (const code of origin ? wanted : []) {
      const point = countryPoint(code)
      if (arcs.has(code) || !point || !origin) continue
      const arc = engine.addArc(origin, point, { draw1: 0, alpha: 0.6 })
      engine.tween(arc, 'draw1', 1, 0.9)
      arcs.set(code, arc)
    }
  }, [engine, origin, routeKey])
  useEffect(() => {
    const arcs = arcsRef.current
    return () => {
      for (const arc of arcs.values()) engine?.removeArc(arc)
      arcs.clear()
    }
  }, [engine, origin])
  // Their countries are outlined too, also without a known place of the user.
  useEffect(() => {
    engine?.setRoutes(routeKey ? routeKey.split(',') : [])
    return () => engine?.setRoutes([])
  }, [engine, routeKey])
  useEffect(() => () => shell.setShot(null), [shell])
  useEffect(() => () => window.clearTimeout(infoTimerRef.current), [])
  const showInfo = (card: InfoCard) => {
    window.clearTimeout(infoTimerRef.current)
    setInfo(card)
  }
  const hideInfo = () => {
    window.clearTimeout(infoTimerRef.current)
    infoTimerRef.current = window.setTimeout(() => setInfo(null), CARD_CLOSE_MS)
  }
  // Hovering, focusing or tapping a label opens its card; leaving both or Escape closes it.
  const anchor = (card: InfoCard) => ({
    onPointerEnter: () => showInfo(card),
    onPointerLeave: hideInfo,
    onFocus: () => showInfo(card),
    onBlur: (event: ReactFocusEvent<HTMLDivElement>) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null))
        hideInfo()
    },
    onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (event.key === 'Escape') setInfo(null)
    },
  })

  const hoverMarker = globe.hover
    ? markers.find((marker) => marker.code === globe.hover?.code)
    : undefined
  const hoverLabel = globe.hover
    ? globeLabel(
        globe.hover.code,
        {
          hovered: hoverRow && { ...hoverRow, delay: measured(hoverRow) },
          chosen: server,
          chosenShown: phase !== 'off' && !!current,
        },
        language,
      )
    : null
  const serversOf = (count: number) =>
    count > 1 ? t('home.abysse.globe.servers', { count }) : ''
  const hoverNote = !globe.hover
    ? ''
    : globe.hover.armed
      ? open
        ? t('home.abysse.globe.againPick')
        : phase !== 'off' && globe.hover.code === server?.code
          ? t('home.abysse.globe.already')
          : phase !== 'off'
            ? t('home.abysse.globe.againSwitch')
            : t('home.abysse.globe.againConnect')
      : hoverLabel?.server
        ? hoverLabel.server.delay != null
          ? `${hoverLabel.server.delay} ${t('home.abysse.ms')}`
          : ''
        : hoverMarker?.live
          ? t(
              hoverMarker.live.source === 'measured'
                ? 'home.abysse.globe.liveMeasured'
                : 'home.abysse.globe.liveDeclared',
              { count: hoverMarker.live.count },
            )
          : hoverMarker?.best != null
            ? [serversOf(hoverMarker.count), `${hoverMarker.best} ${t('home.abysse.ms')}`]
                .filter(Boolean)
                .join(' · ')
            : serversOf(hoverMarker?.count ?? 0)

  return (
    <section
      ref={sectionRef}
      className={`page page-home is-current${open ? ' is-picking' : ''}`}
      id="page-home"
      data-page="home"
      aria-label={t(navigationItems.home.label)}
    >
      <OrbitaHomeView
        phase={phase}
        requested={requested}
        problem={problem}
        proxyOnly={proxyOnly}
        interrupted={interrupted}
        loading={loading}
        busy={working}
        hasProfile={!!current}
        error={
          error ||
          (profilesError ? t('profiles.page.feedback.errors.readFailed') : '')
        }
        traffic={traffic}
        usage={current?.extra ?? undefined}
        server={server}
        mode={mode}
        connectedAt={connectedSince}
        picking={open}
        protection={<InterruptedProtection />}
        cardRef={cardRef}
        onToggle={() => void toggle()}
        onOpenPicker={openPicker}
        onAddProfile={() => {
          if (profiles && !current) setSubscriptionOpen(true)
        }}
        routeNote={
          live.unknown
            ? t('home.abysse.globe.unknownExit', { count: live.unknown })
            : undefined
        }
        onOpenMode={() =>
          void navigate(`${navigationItems.settings.path}?section=network`)
        }
      />
      <OrbitaServerPicker
        open={open}
        groups={sections}
        initialGroup={primary?.name}
        pending={selecting || isProxyViewPending}
        testing={testing}
        abysse={verge?.abysse_ping ?? true}
        timeout={timeout}
        direct={mode === 'direct'}
        error={
          pickerError ||
          (isProxyViewError ? t('home.abysse.serversError') : undefined)
        }
        found={found}
        openedAt={openedAt}
        deepCheckProfile={advanced ? (current?.uid ?? undefined) : undefined}
        cardRef={cardRef}
        onClose={closePicker}
        onSelect={(group, row) => void select(group, row)}
        onTest={() => void test()}
        onTestRow={(group, row) => void testRow(group, row)}
        onSettings={(row) => {
          setSettings({ name: row.name, label: row.labelled ? row.label : '' })
          setSettingsOpen(true)
        }}
        onRevert={revert}
        onHover={(code, row) => {
          setHoverRow(row ?? null)
          globe.setHover(code)
        }}
      />
      <div className="globe-labels" id="globe-labels">
        <div
          className={`glabel-anchor${info === 'origin' ? ' is-open' : ''}`}
          ref={globe.originLabelRef}
          {...anchor('origin')}
        >
          <button
            type="button"
            className="glabel glabel-origin"
            aria-expanded={info === 'origin'}
            aria-controls="globe-info-origin"
            onClick={() => showInfo('origin')}
          >
            <i aria-hidden="true" />
            {t('home.abysse.globe.you')}
          </button>
          {info === 'origin' && (
            <NetworkCard
              id="globe-info-origin"
              title={t('home.abysse.network.you')}
              note={t('home.abysse.network.youNote')}
              lookup={local.data}
              loading={
                localRefresh.refreshing || (!local.data && local.isFetching)
              }
              refreshFailure={localRefresh.failure}
              onRefresh={() => void localRefresh.refresh()}
            />
          )}
        </div>
        <div
          className={`glabel-anchor${info === 'server' ? ' is-open' : ''}`}
          ref={globe.serverLabelRef}
          {...anchor('server')}
        >
          <button
            type="button"
            className="glabel glabel-server"
            aria-expanded={info === 'server'}
            aria-controls="globe-info-server"
            onClick={() => showInfo('server')}
          >
            <i aria-hidden="true" />
            <span>
              {server?.label ?? ''}
              {server?.delay != null && (
                <small>
                  {server.delay} {t('home.abysse.ms')}
                </small>
              )}
            </span>
          </button>
          {info === 'server' && server && (
            <NetworkCard
              id="globe-info-server"
              title={server.label}
              note={t('home.abysse.network.serverNote')}
              lookup={exit.data}
              loading={exit.isFetching || (phase === 'on' && !exit.data)}
              declared={server.code}
              onRefresh={() => void exit.refetch()}
            />
          )}
        </div>
        <div
          className="glabel glabel-hover"
          ref={globe.hoverLabelRef}
          aria-hidden="true"
        >
          <span>
            {hoverLabel?.title ?? ''}
            {hoverNote && <small>{hoverNote}</small>}
          </span>
        </div>
      </div>
      {settings && current?.uid && (
        <ServerSettingsDialog
          key={settings.name}
          open={settingsOpen}
          profileUid={current.uid}
          name={settings.name}
          label={settings.label || undefined}
          onClose={() => setSettingsOpen(false)}
        />
      )}
      {subscriptionOpen && (
        <SubscriptionDialog onClose={() => setSubscriptionOpen(false)} />
      )}
    </section>
  )
}
