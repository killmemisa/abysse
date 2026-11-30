import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from 'react'

import type { CountryPoint } from '../countries'
import type { SceneProjection, SpaceEngine } from '../scene/engine'

import type { LiveRoute } from './live-routes'

export type GlobeMarker = CountryPoint & {
  /** Servers the subscription declares for this country. */
  count: number
  /** The lowest measured delay among them, when one was measured. */
  best: number | null
  /** Active connections that leave through this country right now. */
  live?: LiveRoute
}

export type GlobeHover = { code: string; armed: boolean }

interface Options {
  engine: SpaceEngine | null
  sectionRef: RefObject<HTMLElement | null>
  markers: GlobeMarker[]
  origin: CountryPoint | null
  server: CountryPoint | null
  /** The route and its ends are shown while a connection is wanted. */
  routed: boolean
  picking: boolean
  /** First click on a country while the server list is open. */
  onFind: (code: string) => void
  /** Second click on the same country within the confirmation time. */
  onConfirm: (code: string) => void
}

const CONFIRM_MS = 1400
/** Room an info card needs beside and below its label before it turns to the other side. */
const CARD_ROOM = { x: 330, y: 300 }

/**
 * A label moved by a fraction of a device pixel is resampled by the compositor
 * and its text goes soft, so it moves by whole device pixels.
 */
function snap(value: number) {
  const ratio = window.devicePixelRatio || 1
  return Math.round(value * ratio) / ratio
}

/**
 * Writes a label's attribute or style only when it changes: every write, even of
 * the same value, makes the page send a new frame with all its glass.
 */
function setData(element: HTMLElement, key: string, value: string) {
  if (element.dataset[key] !== value) element.dataset[key] = value
}
// The last value written, as given: the style reads back serialized (`0` as `0px`).
const written = new WeakMap<HTMLElement, Map<string, string>>()
function setStyle(element: HTMLElement, name: string, value: string) {
  let last = written.get(element)
  if (!last) {
    last = new Map()
    written.set(element, last)
  }
  if (last.get(name) === value) return
  last.set(name, value)
  element.style.setProperty(name, value)
}

/**
 * Moves a label to its point. Its glass fades by `--glabel-alpha` (orbita.css):
 * a fading ancestor would take the scene away from the glass inside it.
 */
function place(
  element: HTMLElement | null,
  point: SceneProjection | null,
  dx: number,
  dy: number,
  show: boolean,
  box?: { width: number; height: number },
) {
  if (!element) return
  if (!point || point.visible < 0.05) {
    setStyle(element, '--glabel-alpha', '0')
    setData(element, 'shown', 'false')
    return
  }
  const x = snap(point.x + dx)
  const y = snap(point.y + dy)
  // A hidden label keeps following its point, so it fades out where the point is.
  setStyle(element, 'transform', `translate3d(${x}px, ${y}px, 0)`)
  setStyle(
    element,
    '--glabel-alpha',
    show ? String(Math.min(1, point.visible * 1.2)) : '0',
  )
  setData(element, 'shown', String(show && point.visible > 0.3))
  if (box) {
    setData(element, 'side', x > box.width - CARD_ROOM.x ? 'left' : 'right')
    setData(element, 'edge', y > box.height - CARD_ROOM.y ? 'top' : 'bottom')
  }
}

/**
 * The globe of the home screen: turning, zooming, country points and the labels
 * that follow them. One click on a country brings it close; a second click on
 * it within 1.4 s confirms it. A plain click never nudges the spin: the drag
 * starts only once the pointer has travelled.
 */
export function useGlobe(options: Options) {
  const liveRef = useRef(options)
  useEffect(() => {
    liveRef.current = options
  })
  const originLabelRef = useRef<HTMLDivElement>(null)
  const serverLabelRef = useRef<HTMLDivElement>(null)
  const hoverLabelRef = useRef<HTMLDivElement>(null)
  const hoverSetterRef = useRef<(code: string | null) => void>(() => {})
  const [hover, setHover] = useState<GlobeHover | null>(null)
  // The country whose text the hover label holds now: the frame shows the label
  // only for it, so no frame shows an empty box or another country's text.
  const shownRef = useRef<string | null>(null)
  useLayoutEffect(() => {
    shownRef.current = hover?.code ?? null
  }, [hover])
  const { engine, sectionRef } = options

  useEffect(() => {
    const section = sectionRef.current
    const stage = section?.parentElement
    if (!engine || !section || !stage) return
    let drag: {
      x: number
      y: number
      sx: number
      sy: number
      moved: boolean
    } | null = null
    let pointerCode: string | null = null
    let hoverCode: string | null = null
    let armed: { code: string; until: number } | null = null
    let armTimer = 0
    // The scene's own coordinates: its canvas also runs under a glass sidebar,
    // so it begins at the window's edge, not at the stage's.
    const sceneBox = section.closest('.window') ?? stage
    const local = (event: PointerEvent | WheelEvent) => {
      const rect = sceneBox.getBoundingClientRect()
      return [event.clientX - rect.left, event.clientY - rect.top] as const
    }
    const onEmptyStage = (event: Event) =>
      event.target === stage || event.target === section
    const armedCountry = () =>
      armed && performance.now() < armed.until ? armed.code : null
    const publish = () => {
      const code = armedCountry() ?? hoverCode
      // Without a country the label keeps the last one's text while it fades out.
      if (code) setHover({ code, armed: armedCountry() === code })
    }
    const setGlobeHover = (code: string | null) => {
      if (hoverCode === code) return
      hoverCode = code
      engine.setHover(code)
      publish()
    }
    hoverSetterRef.current = setGlobeHover
    const disarm = () => {
      armed = null
      window.clearTimeout(armTimer)
    }
    const markerAt = (x: number, y: number) => {
      let best: string | null = null
      let bestDistance = 18
      for (const marker of liveRef.current.markers) {
        const point = engine.project(marker.lat, marker.lon)
        if (!point || point.visible < 0.3) continue
        const distance = Math.hypot(point.x - x, point.y - y)
        if (distance < bestDistance) {
          bestDistance = distance
          best = marker.code
        }
      }
      return best
    }
    const clickCountry = (code: string) => {
      const marker = liveRef.current.markers.find((item) => item.code === code)
      if (!marker) return
      if (armedCountry() === code) {
        disarm()
        publish()
        liveRef.current.onConfirm(code)
        return
      }
      armed = { code, until: performance.now() + CONFIRM_MS }
      window.clearTimeout(armTimer)
      armTimer = window.setTimeout(() => {
        disarm()
        if (liveRef.current.picking) publish()
        else setGlobeHover(pointerCode)
        publish()
      }, CONFIRM_MS)
      if (liveRef.current.picking) {
        liveRef.current.onFind(code)
        setGlobeHover(code)
      } else {
        engine.focusCountry(marker.lat, marker.lon)
        setGlobeHover(code)
      }
      publish()
    }
    const down = (event: PointerEvent) => {
      if (!onEmptyStage(event) || event.button !== 0) return
      const [x, y] = local(event)
      if (!engine.pick(x, y)?.hit) return
      drag = {
        x: event.clientX,
        y: event.clientY,
        sx: event.clientX,
        sy: event.clientY,
        moved: false,
      }
      stage.setPointerCapture(event.pointerId)
    }
    const move = (event: PointerEvent) => {
      if (drag) {
        if (!drag.moved) {
          if (Math.hypot(event.clientX - drag.sx, event.clientY - drag.sy) <= 4)
            return
          drag.moved = true
          engine.beginDrag()
          stage.classList.add('is-grabbing')
          disarm()
        }
        const dx = event.clientX - drag.x
        const dy = event.clientY - drag.y
        drag.x = event.clientX
        drag.y = event.clientY
        engine.drag(dx, dy)
        return
      }
      const empty = onEmptyStage(event)
      const [x, y] = local(event)
      const code = empty ? markerAt(x, y) : null
      pointerCode = code
      stage.classList.toggle('is-pointing', !!code)
      stage.classList.toggle('is-grab', !code && empty && !!engine.pick(x, y)?.hit)
      // The country waiting for its second click stays lit while the pointer wanders.
      if (!liveRef.current.picking) setGlobeHover(code ?? armedCountry())
    }
    const up = (event: PointerEvent) => {
      if (!drag) return
      const ended = drag
      drag = null
      if (ended.moved) {
        engine.endDrag()
        stage.classList.remove('is-grabbing')
        return
      }
      if (event.type !== 'pointerup') return
      const [x, y] = local(event)
      const code = markerAt(x, y)
      if (code) clickCountry(code)
    }
    const wheel = (event: WheelEvent) => {
      if (!onEmptyStage(event)) return
      const [x, y] = local(event)
      if (!engine.pick(x, y)?.hit) return
      event.preventDefault()
      engine.zoomBy(event.deltaY)
    }
    const frame = () => {
      const { origin, server, routed, markers } = liveRef.current
      const labels = originLabelRef.current?.parentElement
      const box = labels
        ? { width: labels.clientWidth, height: labels.clientHeight }
        : undefined
      // The user's point is always labelled: its card tells where the user is.
      place(
        originLabelRef.current,
        origin ? engine.project(origin.lat, origin.lon) : null,
        12,
        -12,
        true,
        box,
      )
      place(
        serverLabelRef.current,
        server ? engine.project(server.lat, server.lon) : null,
        14,
        -30,
        routed,
        box,
      )
      const code = armedCountry() ?? hoverCode
      const shown = shownRef.current
      const marker = shown ? markers.find((item) => item.code === shown) : null
      place(
        hoverLabelRef.current,
        marker ? engine.project(marker.lat, marker.lon) : null,
        14,
        8,
        !!code && code === shown,
      )
    }
    engine.on('frame', frame)
    stage.addEventListener('pointerdown', down)
    stage.addEventListener('pointermove', move)
    stage.addEventListener('pointerup', up)
    stage.addEventListener('pointercancel', up)
    stage.addEventListener('wheel', wheel, { passive: false })
    return () => {
      engine.off('frame', frame)
      stage.removeEventListener('pointerdown', down)
      stage.removeEventListener('pointermove', move)
      stage.removeEventListener('pointerup', up)
      stage.removeEventListener('pointercancel', up)
      stage.removeEventListener('wheel', wheel)
      stage.classList.remove('is-grabbing', 'is-pointing', 'is-grab')
      window.clearTimeout(armTimer)
      hoverSetterRef.current = () => {}
      engine.setHover(null)
    }
  }, [engine, sectionRef])

  return {
    /** The country the hover label tells about; the last one while the label fades out. */
    hover,
    originLabelRef,
    serverLabelRef,
    hoverLabelRef,
    /** Lights a country from outside the globe (a row of the server list). */
    setHover: (code: string | null) => hoverSetterRef.current(code),
  }
}
