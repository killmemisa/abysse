import brandIcon from '@/assets/image/orbita-brand.png'
import { coreAlertClose, coreAlertReady } from '@/services/core-alert'

import './alert.css'

/** Everything the card shows is decided and translated by the backend. */
type AlertView = {
  incident: string
  title: string
  lines: string[]
  repeats: number
  at: number
  language: string | null
  hue: number | null
  lightness: number | null
  open: string
  close: string
}

declare global {
  interface Window {
    __ABYSSE_CORE_ALERT__?: AlertView
    __abysseCoreAlert?: { update: (view: AlertView) => void }
  }
}

const LOCALES: Record<string, string> = {
  jp: 'ja',
  zh: 'zh-CN',
  zhtw: 'zh-TW',
}
const RIGHT_TO_LEFT = new Set(['ar', 'fa'])

const root = document.querySelector<HTMLElement>('#core-alert')
const initial = window.__ABYSSE_CORE_ALERT__

if (root && initial) {
  const part = <T extends Element>(selector: string) =>
    root.querySelector<T>(selector)
  const open = part<HTMLButtonElement>('.alert-open')
  const close = part<HTMLButtonElement>('.alert-close')
  const title = part<HTMLElement>('.alert-title')
  const lines = part<HTMLElement>('.alert-lines')
  const repeats = part<HTMLElement>('.alert-repeats')
  const time = part<HTMLTimeElement>('.alert-time')
  const timer = part<HTMLElement>('.alert-timer')
  const icon = part<HTMLImageElement>('.alert-icon img')
  let shown = 0
  let reported = 0

  const clock = (view: AlertView) => {
    const locale = view.language
      ? (LOCALES[view.language] ?? view.language)
      : undefined
    const options = { hour: '2-digit', minute: '2-digit' } as const
    try {
      return new Date(view.at).toLocaleTimeString(locale, options)
    } catch {
      return new Date(view.at).toLocaleTimeString(undefined, options)
    }
  }

  const report = (incident: string) => {
    const height = Math.ceil(root.getBoundingClientRect().height)
    if (!height || height === reported) return
    reported = height
    void coreAlertReady(incident, height).catch(() => {})
  }

  const paint = (view: AlertView) => {
    const style = document.documentElement.style
    if (view.hue !== null) style.setProperty('--hue', String(view.hue))
    if (view.lightness !== null)
      style.setProperty('--light', `${view.lightness}%`)
    if (view.language) {
      document.documentElement.lang = LOCALES[view.language] ?? view.language
      document.documentElement.dir = RIGHT_TO_LEFT.has(view.language)
        ? 'rtl'
        : 'ltr'
    }
    if (title) title.textContent = view.title
    lines?.replaceChildren(
      ...view.lines.map((text) => {
        const line = document.createElement('span')
        line.textContent = text
        return line
      }),
    )
    if (time) {
      time.dateTime = new Date(view.at).toISOString()
      time.textContent = clock(view)
    }
    if (repeats) {
      repeats.hidden = view.repeats < 2
      repeats.textContent = `×${view.repeats}`
    }
    if (open) open.title = view.open
    if (close) {
      close.title = view.close
      close.setAttribute('aria-label', view.close)
    }
    // The backend keeps the card for a full period after each repeat.
    if (timer && view.repeats !== shown) {
      timer.style.animation = 'none'
      void timer.offsetWidth
      timer.style.animation = ''
    }
    shown = view.repeats
    root.hidden = false
    report(view.incident)
  }

  const leave = (opened: boolean) => {
    if (root.classList.contains('is-closing')) return
    root.classList.add('is-closing')
    void coreAlertClose(initial.incident, opened).catch(() => {})
  }

  if (icon) icon.src = brandIcon
  open?.addEventListener('click', () => leave(true))
  close?.addEventListener('click', () => leave(false))
  window.__abysseCoreAlert = { update: paint }
  paint(initial)
  // The text may wrap differently once the font has loaded.
  void document.fonts.ready.then(() => report(initial.incident))
}
