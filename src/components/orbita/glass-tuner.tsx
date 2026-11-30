import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent,
} from 'react'
import { createRoot } from 'react-dom/client'
import { useTranslation } from 'react-i18next'

import {
  GLASS_RANGES,
  resetGlassTuning,
  setGlassTuning,
  useGlassTuning,
  type GlassTuning,
} from '@/components/abysse/appearance-glass'
import { OrbitaIcon } from '@/components/profile/orbita-icon'

import './glass-tuner.css'

const PANEL_ID = 'glass-tuner'
const HOST_ID = 'glass-tuner-host'
// Longer than the closing animation, for when reduced motion turns it off.
const CLOSE_MS = 400

type Phase = 'closed' | 'open' | 'closing'
type Text =
  | 'title'
  | 'subtitle'
  | 'close'
  | 'section'
  | 'density'
  | 'blur'
  | 'spec'
  | 'refract'
  | 'backdrop'
  | 'dim'
  | 'copy'
  | 'copied'
  | 'copyManual'
  | 'reset'
  | 'report'
type Slider = readonly [keyof GlassTuning, Text, string]

// The stand's «Стекло» section, then the dimming behind the panels.
const SECTIONS: readonly (readonly [Text, readonly Slider[]])[] = [
  [
    'section',
    [
      ['glass', 'density', '%'],
      ['blur', 'blur', ' px'],
      ['spec', 'spec', '%'],
      ['refract', 'refract', '%'],
    ],
  ],
  ['backdrop', [['dim', 'dim', '%']]],
]

let phase: Phase = 'closed'
let opener: HTMLElement | null = null
let closeTimer = 0
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
const getPhase = () => phase

function setPhase(next: Phase) {
  if (phase === next) return
  phase = next
  for (const listener of listeners) listener()
}

// The panel has a root of its own beside the app's, so it stays open from
// page to page while the glass is judged on every screen.
function mountHost() {
  if (document.getElementById(HOST_ID)) return
  const host = document.createElement('div')
  host.id = HOST_ID
  host.className = 'orbita glass-tuner-host'
  document.body.append(host)
  createRoot(host).render(<GlassTunerHost />)
}

function open(from: HTMLElement) {
  opener = from
  window.clearTimeout(closeTimer)
  mountHost()
  setPhase('open')
}

function close() {
  if (phase !== 'open') return
  const inside = document
    .getElementById(PANEL_ID)
    ?.contains(document.activeElement)
  setPhase('closing')
  closeTimer = window.setTimeout(finish, CLOSE_MS)
  if (inside && opener?.isConnected) opener.focus({ preventScroll: true })
}

function finish() {
  window.clearTimeout(closeTimer)
  if (phase === 'closing') setPhase('closed')
}

// Unmounted when closed, so every opening starts clean.
function GlassTunerHost() {
  const current = useSyncExternalStore(subscribe, getPhase)
  if (current === 'closed') return null
  return <GlassTunerPanel closing={current === 'closing'} />
}

function GlassTunerPanel({ closing }: { closing: boolean }) {
  const { t } = useTranslation()
  const tuning = useGlassTuning()
  const panelRef = useRef<HTMLElement>(null)
  const [manual, setManual] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (closing) return
    panelRef.current
      ?.querySelector<HTMLElement>('input')
      ?.focus({ preventScroll: true })
  }, [closing])

  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 2000)
    return () => window.clearTimeout(timer)
  }, [copied])

  const label = (name: Text) => t(`settings.orbita.look.glass.${name}`)
  const copy = async () => {
    const text = [
      label('report'),
      ...SECTIONS.flatMap(([, sliders]) =>
        sliders.map(
          ([key, name, unit]) => `${label(name)}: ${tuning[key]}${unit}`,
        ),
      ),
    ].join('\n')
    try {
      await writeText(text)
      setManual(null)
      // Said on the button itself: a notice would sit over the panel's foot.
      setCopied(true)
    } catch {
      // The text stays in the panel to copy by hand.
      setManual(text)
    }
  }
  const keyboard = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    close()
  }

  return (
    <aside
      ref={panelRef}
      id={PANEL_ID}
      className="glass-tuner"
      role="dialog"
      aria-modal="false"
      aria-labelledby={`${PANEL_ID}-title`}
      aria-describedby={`${PANEL_ID}-note`}
      data-closing={closing || undefined}
      onKeyDown={keyboard}
      onAnimationEnd={(event) => {
        if (event.target === event.currentTarget) finish()
      }}
    >
      <header className="gt-head">
        <div>
          <h2 id={`${PANEL_ID}-title`}>{label('title')}</h2>
          <p id={`${PANEL_ID}-note`}>{label('subtitle')}</p>
        </div>
        <button
          type="button"
          className="icon-btn"
          aria-label={label('close')}
          title={label('close')}
          onClick={close}
        >
          <OrbitaIcon name="close" />
        </button>
      </header>
      <div className="gt-body">
        {SECTIONS.map(([section, sliders]) => (
          <section key={section} className="gt-sec">
            <h3>{label(section)}</h3>
            {sliders.map(([key, name, unit]) => {
              const [min, max] = GLASS_RANGES[key]
              const value = tuning[key]
              const id = `${PANEL_ID}-${key}`
              const fill = `${(((value - min) / (max - min)) * 100).toFixed(1)}%`
              return (
                <div key={key} className="gt-row">
                  <div className="gt-row-head">
                    <label htmlFor={id}>{label(name)}</label>
                    <output htmlFor={id}>
                      {value}
                      {unit}
                    </output>
                  </div>
                  <input
                    id={id}
                    type="range"
                    min={min}
                    max={max}
                    step={1}
                    value={value}
                    aria-valuetext={`${value}${unit}`}
                    style={{ '--fill': fill } as CSSProperties}
                    onChange={(event) =>
                      setGlassTuning({ [key]: Number(event.target.value) })
                    }
                  />
                </div>
              )
            })}
          </section>
        ))}
      </div>
      <footer className="gt-foot">
        {manual !== null && (
          <>
            <p className="gt-manual-note">{label('copyManual')}</p>
            <textarea
              className="f-input is-short"
              rows={6}
              readOnly
              spellCheck={false}
              aria-label={label('report')}
              value={manual}
              onFocus={(event) => event.currentTarget.select()}
            />
          </>
        )}
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => void copy()}
        >
          <OrbitaIcon name={copied ? 'check' : 'copy'} />
          {label(copied ? 'copied' : 'copy')}
        </button>
        <span className="sr-only" role="status">
          {copied ? label('copied') : ''}
        </span>
        <button
          type="button"
          className="btn btn-ghost"
          onClick={() => {
            setManual(null)
            resetGlassTuning()
          }}
        >
          <OrbitaIcon name="reset" />
          {label('reset')}
        </button>
      </footer>
    </aside>
  )
}

/** The Appearance row that opens the glass tuner and closes it again. */
export function GlassTunerRow() {
  const { t } = useTranslation()
  const current = useSyncExternalStore(subscribe, getPhase)
  const expanded = current === 'open'
  return (
    <button
      type="button"
      className="srow-set srow-link"
      aria-haspopup="dialog"
      aria-expanded={expanded}
      aria-controls={expanded ? PANEL_ID : undefined}
      onClick={(event) => {
        if (expanded) close()
        else open(event.currentTarget)
      }}
    >
      <span className="srow-set-copy">
        <strong>{t('settings.orbita.look.glass.tune')}</strong>
        <small>{t('settings.orbita.look.glass.tuneHint')}</small>
      </span>
      <OrbitaIcon name="chevron" />
    </button>
  )
}
