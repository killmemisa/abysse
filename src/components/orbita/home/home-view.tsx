import {
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react'
import { useTranslation } from 'react-i18next'

import { useGlassRefract } from '@/components/abysse/appearance-glass'
import { OrbitaIcon } from '@/components/profile/orbita-icon'
import parseTraffic from '@/utils/parse-traffic'

import { localeOf } from '../countries'
import { Flag } from '../flag'
import type { SceneConnection } from '../scene/engine'
import { useOrbitaScene } from '../scene/scene-context'
import { useOrbitaShell } from '../shell'

import {
  edgeGlassTiles,
  fillGlassFilter,
  lensMap,
  neutralMap,
} from './glass'
import { GlassMapPieces } from './glass-pieces'

/** Pace of the interface as saved in the Orbita v2 stand. */
const PACE = 0.82
const SAMPLES = 32
const SLOW_AFTER = 6

export type HomeServer = {
  name: string
  /** The name shown: the person's label, else the subscription's name for the screen. */
  label: string
  code: string | null
  delay: number | null
  /** What the subscription says about the server. */
  description?: string
}

/** Why a connection that is up does not carry traffic through a server. */
export type HomeProblem =
  | 'noSubscription'
  | 'noServer'
  | 'offline'
  | 'timeout'
  | 'rejected'
  | 'failed'

export interface OrbitaHomeViewProps {
  phase: SceneConnection
  /** The user asked for the connection: the button offers to end it. */
  requested: boolean
  problem: HomeProblem | null
  /** The system proxy alone carries the connection, so not every program goes through it. */
  proxyOnly: boolean
  /** A connection is wanted, yet the core is not running. */
  interrupted: boolean
  loading: boolean
  /** A request is in flight: the button waits for it. */
  busy: boolean
  hasProfile: boolean
  error: string
  traffic?: { down: number; up: number }
  usage?: { upload?: number; download?: number; total?: number; expire?: number }
  server: HomeServer | null
  mode: string
  connectedAt: number | null
  picking: boolean
  /** Shown under the status while the connection is interrupted. */
  protection?: ReactNode
  cardRef: RefObject<HTMLButtonElement | null>
  onToggle: () => void
  onOpenPicker: () => void
  onAddProfile: () => void
  onOpenMode: () => void
  /** Traffic the globe cannot place: its exit country is not known. */
  routeNote?: string
}

const pingClass = (delay: number) =>
  delay < 80 ? 'good' : delay < 160 ? 'mid' : 'bad'

export function Ping({ delay, unit }: { delay: number; unit: string }) {
  return (
    <span className={`ping ${pingClass(delay)}`}>
      <span className="bars">
        <i />
        <i />
        <i />
      </span>
      <span className="ping-num">
        <b>{delay}</b> {unit}
      </span>
    </span>
  )
}

function sparkPath(history: number[], floor: number) {
  const max = Math.max(...history, floor)
  const w = 64
  const h = 20
  const n = history.length
  const points = history.map(
    (value, i) => [(i / (n - 1)) * w, h - 2 - (value / max) * (h - 4)] as const,
  )
  let d = `M${points[0][0].toFixed(1)} ${points[0][1].toFixed(1)}`
  for (let i = 1; i < n; i++) {
    const p0 = points[i - 2] ?? points[i - 1]
    const p1 = points[i - 1]
    const p2 = points[i]
    const p3 = points[i + 1] ?? p2
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6]
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6]
    d += ` C${c1[0].toFixed(1)} ${c1[1].toFixed(1)} ${c2[0].toFixed(1)} ${c2[1].toFixed(1)} ${p2[0].toFixed(1)} ${p2[1].toFixed(1)}`
  }
  return d
}

/** Seconds since this element appeared: it is mounted only while connecting. */
function ConnectingStatus({
  connecting,
  slow,
  locale,
}: {
  connecting: string
  slow: string
  locale: string
}) {
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    const started = performance.now()
    const timer = window.setInterval(
      () => setSeconds(Math.floor((performance.now() - started) / 1000)),
      500,
    )
    return () => window.clearInterval(timer)
  }, [])
  return (
    <>
      <span id="status-text">{seconds >= SLOW_AFTER ? slow : connecting}</span>
      {seconds >= SLOW_AFTER && (
        <span className="status-timer">
          {new Intl.NumberFormat(locale, {
            style: 'unit',
            unit: 'second',
            unitDisplay: 'narrow',
          }).format(seconds)}
        </span>
      )}
    </>
  )
}

function SessionTimer({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 500)
    return () => window.clearInterval(timer)
  }, [])
  const s = Math.max(0, Math.floor((now - since) / 1000))
  const pad = (n: number) => String(n).padStart(2, '0')
  return (
    <span className="status-timer">
      {pad(Math.floor(s / 3600))}:{pad(Math.floor((s % 3600) / 60))}:
      {pad(s % 60)}
    </span>
  )
}

export function OrbitaHomeView(props: OrbitaHomeViewProps) {
  const {
    phase,
    requested,
    problem,
    proxyOnly,
    interrupted,
    loading,
    busy,
    hasProfile,
    error,
    traffic,
    usage,
    server,
    mode,
    connectedAt,
    picking,
    protection,
    cardRef,
    onToggle,
    onOpenPicker,
    onAddProfile,
    onOpenMode,
    routeNote,
  } = props
  const { t, i18n } = useTranslation()
  const shell = useOrbitaShell()
  const scene = useOrbitaScene()
  const language = i18n.resolvedLanguage || 'en'
  const columnRef = useRef<HTMLDivElement>(null)
  const orbRef = useRef<HTMLButtonElement>(null)
  const progressRef = useRef({ frame: 0, start: 0, value: 0, shown: phase })
  const cardFilterRef = useRef<SVGFilterElement>(null)
  const [lens] = useState(lensMap)
  const refract = useGlassRefract()

  // The rim light covers most of the ring in the usual time and then only creeps
  // on, never closing it: the ring closes once the connection is really up.
  useEffect(() => {
    const orb = orbRef.current
    if (!orb) return
    const progress = progressRef.current
    const previous = progress.shown
    const reduced =
      window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
      !!orb.closest('.reduce-motion')
    const settle = (next: SceneConnection) => {
      progress.shown = next
      orb.dataset.state = next
      orb.style.removeProperty('--p')
      orb.style.removeProperty('transition')
      orb.classList.remove('is-searching')
      shell.setPhase(next)
    }
    const flash = (name: string) => {
      orb.classList.remove(name)
      void orb.offsetWidth
      orb.classList.add(name)
    }
    cancelAnimationFrame(progress.frame)
    if (phase === 'connecting') {
      if (previous !== 'connecting') {
        progress.start = performance.now()
        progress.value = 0
        // Set at once: until the first frame the state's own full ring would show.
        orb.style.transition = 'none'
        orb.style.setProperty('--p', '0')
      }
      progress.shown = 'connecting'
      orb.dataset.state = 'connecting'
      shell.setPhase('connecting')
      const usual = 1.9 * PACE
      const tick = (now: number) => {
        progress.frame = requestAnimationFrame(tick)
        const seconds = Math.max(0, (now - progress.start) / 1000)
        const a = Math.min(seconds / usual, 1)
        const head = 0.78 * (1 - Math.pow(1 - a, 2.2))
        const creep =
          seconds > usual ? 0.16 * (1 - Math.exp(-(seconds - usual) / 9)) : 0
        progress.value = reduced ? 0.78 : head + creep
        orb.style.setProperty('--p', progress.value.toFixed(4))
        orb.classList.toggle('is-searching', seconds > 2.6 * PACE)
      }
      progress.frame = requestAnimationFrame(tick)
    } else if (
      phase === 'on' &&
      previous === 'connecting' &&
      !reduced &&
      !document.hidden
    ) {
      const from = progress.value
      const started = performance.now()
      const duration = 480 * PACE
      orb.classList.remove('is-searching')
      const tick = (now: number) => {
        const k = Math.min(1, Math.max(0, (now - started) / duration))
        orb.style.setProperty(
          '--p',
          (from + (1 - from) * (1 - Math.pow(1 - k, 3))).toFixed(4),
        )
        if (k < 1) {
          progress.frame = requestAnimationFrame(tick)
          return
        }
        settle('on')
        flash('just-connected')
      }
      progress.frame = requestAnimationFrame(tick)
    } else {
      settle(phase)
      if (phase === 'on' && previous === 'connecting') flash('just-connected')
    }
    return () => cancelAnimationFrame(progress.frame)
  }, [phase, shell])
  useEffect(() => () => shell.setPhase('off'), [shell])

  // The planet of the home shot keeps clear of this column; the scene keeps the last
  // edge after the screen is left, so the flight away from it does not jump.
  useEffect(() => {
    const column = columnRef.current
    const frame = column?.closest('.window')
    if (!scene || !column || !frame) return
    // From the stage's edge, as the scene frames the planet: under a glass
    // sidebar the scene's frame begins at the window's edge, the stage beside it.
    const stage = column.closest('.stage') ?? frame
    const measure = () => {
      // The observer's last notice comes as the screen is left, from a column with
      // no box any more: the edge it gave the planet a jerk to the left.
      const box = column.getBoundingClientRect()
      if (!column.isConnected || box.width === 0) return
      scene.setHomeInset(box.right - stage.getBoundingClientRect().left)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(column)
    observer.observe(frame)
    return () => observer.disconnect()
  }, [scene])

  // The server card is the same glass as the button: its map follows its size.
  useEffect(() => {
    const card = cardRef.current
    const filter = cardFilterRef.current
    if (!card || !filter) return
    let key = ''
    const apply = () => {
      const w = card.offsetWidth
      const h = card.offsetHeight
      if (!w || !h) return
      const radius = parseFloat(getComputedStyle(card).borderTopLeftRadius) || 15
      if (key === `${w}x${h}x${radius}`) return
      key = `${w}x${h}x${radius}`
      const map = refract > 0 ? edgeGlassTiles(w, h, radius) : null
      fillGlassFilter(filter, w, h, map, refract)
    }
    const observer = new ResizeObserver(() => requestAnimationFrame(apply))
    observer.observe(card)
    apply()
    return () => observer.disconnect()
  }, [cardRef, refract])

  const [history, setHistory] = useState(() => ({
    sample: traffic,
    down: Array<number>(SAMPLES).fill(0),
    up: Array<number>(SAMPLES).fill(0),
  }))
  if (traffic !== history.sample) {
    setHistory({
      sample: traffic,
      down: [...history.down.slice(1), traffic?.down ?? 0],
      up: [...history.up.slice(1), traffic?.up ?? 0],
    })
  }

  const wanted =
    phase === 'on' || phase === 'connecting' || (!!problem && requested)
  const action = wanted ? t('home.abysse.disconnect') : t('home.abysse.connect')
  // Without a server the traffic leaves directly: a warning, not a failure.
  const direct = problem === 'noSubscription' || problem === 'noServer'
  const rate = (value: number | undefined) => {
    if (!value) return '—'
    const [amount, unit] = parseTraffic(value)
    return (
      <>
        {amount}
        <small>
          {unit}
          {t('home.abysse.perSecond')}
        </small>
      </>
    )
  }
  const used = (usage?.upload ?? 0) + (usage?.download ?? 0)
  const total = usage?.total ?? 0
  const share = total > 0 ? Math.min(1, used / total) : 0

  return (
    <>
      <svg
        width="0"
        height="0"
        style={{ position: 'absolute' }}
        aria-hidden="true"
      >
        <defs>
          <filter
            id="orb-refract"
            x="0"
            y="0"
            width="150"
            height="150"
            filterUnits="userSpaceOnUse"
            primitiveUnits="userSpaceOnUse"
            colorInterpolationFilters="sRGB"
          >
            <feImage
              href={refract > 0 ? lens.url : neutralMap()}
              x="0"
              y="0"
              width="150"
              height="150"
              preserveAspectRatio="none"
              result="map"
            />
            <feDisplacementMap
              in="SourceGraphic"
              in2="map"
              scale={(lens.scale * refract).toFixed(2)}
              xChannelSelector="R"
              yChannelSelector="G"
            />
          </filter>
          <filter
            ref={cardFilterRef}
            id="card-refract"
            x="0"
            y="0"
            width="336"
            height="60"
            filterUnits="userSpaceOnUse"
            primitiveUnits="userSpaceOnUse"
            colorInterpolationFilters="sRGB"
          >
            <GlassMapPieces />
            <feDisplacementMap
              in="SourceGraphic"
              in2="map"
              scale="0"
              xChannelSelector="R"
              yChannelSelector="G"
            />
          </filter>
        </defs>
      </svg>
      <div className="home-col" id="home-col" ref={columnRef}>
        <h1 className="wordmark">
          Abysse<span>.</span>
        </h1>
        <div
          className={`status${
            interrupted
              ? ' is-interrupted'
              : problem && !loading
                ? direct
                  ? ' is-warning'
                  : ' is-interrupted'
                : ''
          }`}
          id="status"
          role="status"
          aria-live="polite"
        >
          <i className="status-dot" />
          {loading ? (
            <span id="status-text">{t('home.abysse.loading')}</span>
          ) : interrupted ? (
            <span id="status-text">{t('home.abysse.interrupted')}</span>
          ) : problem ? (
            <span id="status-text">
              {t(`home.abysse.check.${problem}.title`)}
            </span>
          ) : phase === 'connecting' ? (
            <ConnectingStatus
              connecting={t('home.abysse.connecting')}
              slow={t('home.abysse.slowConnect')}
              locale={localeOf(language)}
            />
          ) : (
            <>
              <span id="status-text">
                {phase === 'on'
                  ? t('home.abysse.connected')
                  : phase === 'disconnecting'
                    ? t('home.abysse.disconnecting')
                    : t('home.abysse.disconnected')}
              </span>
              {phase === 'on' && connectedAt !== null && (
                <SessionTimer since={connectedAt} />
              )}
            </>
          )}
        </div>
        {interrupted && protection}
        {!interrupted && !loading && problem && (
          <p className="status-note" id="status-note">
            {t(`home.abysse.check.${problem}.note`)}
          </p>
        )}

        <div className="orb-wrap">
          <button
            ref={orbRef}
            className="orb"
            id="orb"
            type="button"
            data-state="off"
            data-variant="lens"
            aria-pressed={phase === 'on'}
            aria-label={action}
            disabled={busy || loading || (!hasProfile && !wanted)}
            onClick={onToggle}
          >
            <span className="orb-halo" aria-hidden="true" />
            <span className="orb-shadow" aria-hidden="true" />
            <span className="orb-lens orb-shape" aria-hidden="true" />
            <span className="orb-body" aria-hidden="true">
              <span className="orb-tint orb-shape" />
              <span className="orb-lift orb-shape" />
              <span className="orb-sheen" />
              <span className="orb-caustic" />
              <span className="orb-spill orb-shape">
                <i />
              </span>
              <span className="orb-arc">
                <i />
              </span>
              <span className="orb-scan">
                <i />
              </span>
              <span className="orb-spark">
                <i />
              </span>
              <span className="orb-rim" />
              <span className="orb-rim-in" />
              <OrbitaIcon name="power" className="orb-glyph" />
            </span>
            <span className="orb-burst" aria-hidden="true" />
          </button>
        </div>
        <span className="orb-label" id="orb-label">
          {action}
        </span>
        {error && (
          <div className="inline-error" id="inline-error" role="alert">
            {error}
          </div>
        )}

        <div className="speeds" aria-label={t('home.abysse.trafficStats')}>
          <div className="speed">
            <OrbitaIcon name="down" />
            <span className="speed-copy">
              <strong id="down-val">{rate(traffic?.down)}</strong>
              <small>{t('home.abysse.download')}</small>
            </span>
            <svg className="spark" viewBox="0 0 64 20" preserveAspectRatio="none">
              <path d={sparkPath(history.down, 4 * 1048576)} />
            </svg>
          </div>
          <div className="speed">
            <OrbitaIcon name="up" />
            <span className="speed-copy">
              <strong id="up-val">{rate(traffic?.up)}</strong>
              <small>{t('home.abysse.upload')}</small>
            </span>
            <svg className="spark" viewBox="0 0 64 20" preserveAspectRatio="none">
              <path d={sparkPath(history.up, 0.8 * 1048576)} />
            </svg>
          </div>
        </div>

        <button
          ref={cardRef}
          className="server-card"
          id="server-card"
          type="button"
          aria-haspopup={hasProfile ? 'dialog' : undefined}
          aria-expanded={hasProfile ? picking : undefined}
          disabled={loading}
          onClick={hasProfile ? onOpenPicker : onAddProfile}
        >
          {hasProfile ? (
            <Flag code={server?.code ?? null} />
          ) : (
            <span className="flag flag-add">
              <OrbitaIcon name="plus" />
            </span>
          )}
          <span className="server-copy">
            <small id="server-label" title={server?.description}>
              {hasProfile
                ? t('home.abysse.server')
                : t('home.abysse.getStarted')}
              {hasProfile && server?.description && ` · ${server.description}`}
            </small>
            <strong id="server-name" title={server?.name}>
              {hasProfile
                ? server
                  ? server.label
                  : t('home.abysse.chooseServer')
                : t('home.abysse.addSubscription')}
            </strong>
          </span>
          {hasProfile && server?.delay != null && (
            <Ping delay={server.delay} unit={t('home.abysse.ms')} />
          )}
          <OrbitaIcon name="chevron" className="server-chev" />
        </button>
        {routeNote && <p className="route-note">{routeNote}</p>}
        {hasProfile && mode !== 'rule' && (
          <button className="mode-note" type="button" onClick={onOpenMode}>
            <OrbitaIcon name="alert" />
            <span>
              {mode === 'global'
                ? t('home.abysse.modeNote.global')
                : t('home.abysse.modeNote.direct')}
            </span>
            <u>{t('home.abysse.modeNote.change')}</u>
          </button>
        )}
        {hasProfile && proxyOnly && (
          <button
            className="mode-note"
            id="proxy-note"
            type="button"
            onClick={onOpenMode}
          >
            <OrbitaIcon name="alert" />
            <span>{t('home.abysse.proxyOnly')}</span>
            <u>{t('home.abysse.modeNote.change')}</u>
          </button>
        )}

        {hasProfile && (
          <div className="quota" id="quota">
            <div className="quota-row">
              <span>{t('home.abysse.subscriptionTraffic')}</span>
              <strong>
                {total > 0 ? (
                  <>
                    <span>{parseTraffic(used).join(' ')}</span>{' '}
                    {t('home.abysse.of')} {parseTraffic(total).join(' ')}
                  </>
                ) : (
                  t('home.abysse.unknownLimit')
                )}
              </strong>
            </div>
            <div
              className="quota-track"
              role="progressbar"
              aria-label={t('home.abysse.subscriptionTraffic')}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(share * 100)}
            >
              <span style={{ ['--v' as string]: share.toFixed(4) }} />
            </div>
            {usage?.expire ? (
              <div className="quota-foot">
                {t('home.abysse.validUntil', {
                  date: new Date(usage.expire * 1000).toLocaleDateString(
                    localeOf(language),
                  ),
                })}
              </div>
            ) : null}
          </div>
        )}
      </div>
    </>
  )
}
