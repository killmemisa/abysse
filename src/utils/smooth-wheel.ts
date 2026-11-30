// Smooth mouse-wheel scrolling, as in the Orbita mockup. A notch moves a target
// and the box under the pointer eases after it: position += (target − position)
// · (1 − e^(−dt/τ)), τ = 100 ms, at any frame rate, its tail no slower than one
// scroll step a frame at 60 Hz; within 0.5 px it stands on the target. A
// touchpad, Ctrl+wheel, a sideways wheel and reduced motion keep
// the browser's own scrolling. Notches come in series as in Chromium's
// mouse_wheel_phase_handler (500 ms after the last notch, 10 px slop): every
// notch of a series stays with the box it began on, otherwise the browser would
// scroll that box itself mid-series, the ease would let go and the box would
// jump to its edge.

export const SMOOTH_WHEEL_TAU = 100
export const SERIES_GAP = 500
export const SERIES_SLOP = 10
const MAX_DT = 64
const SNAP = 0.5

export function easeStep(
  current: number,
  target: number,
  dt: number,
  tau = SMOOTH_WHEEL_TAU,
  minSpeed = 0,
) {
  // A frame stamped before the notch arrived waits rather than stepping back.
  const step = Math.min(MAX_DT, Math.max(0, dt))
  const left = target - current
  let move = left * (1 - Math.exp(-step / tau))
  // The tail goes no slower than minSpeed (px per ms) and reaches the target.
  const floor = minSpeed * step
  if (Math.abs(move) < floor)
    move = Math.sign(left) * Math.min(floor, Math.abs(left))
  const next = current + move
  return Math.abs(target - next) < SNAP ? target : next
}

type WheelLike = { deltaMode: number; deltaX: number; deltaY: number }

/** A precision touchpad sends small, often fractional pixel steps; a mouse wheel sends whole notches. */
export function fromTouchpad(event: Pick<WheelLike, 'deltaMode' | 'deltaY'>) {
  return (
    event.deltaMode === 0 &&
    (Math.abs(event.deltaY) < 40 || !Number.isInteger(event.deltaY))
  )
}

export function wheelPixels(
  event: Pick<WheelLike, 'deltaMode' | 'deltaY'>,
  clientHeight: number,
) {
  return event.deltaMode === 1
    ? event.deltaY * 40
    : event.deltaMode === 2
      ? event.deltaY * clientHeight
      : event.deltaY
}

/**
 * The smallest whole number of CSS pixels that is whole device pixels too (4 at
 * 125 %, 2 at 150 %), up to 4; otherwise 1.
 */
export function scrollUnit(ratio: number) {
  for (let n = 1; n <= 4; n++)
    if (Math.abs(n * ratio - Math.round(n * ratio)) < 0.01) return n
  return 1
}

export type WheelBox = {
  scrollTop: number
  readonly scrollHeight: number
  readonly clientHeight: number
  readonly isConnected: boolean
  readonly parentElement: WheelBox | null
}
export type WheelEnv = {
  style(box: WheelBox): { overflowY: string; overscrollY: string }
  root(): WheelBox | null
  frame(callback: (now: number) => void): number
  cancel(id: number): void
  now(): number
  /** The offset a box is set to: whole device pixels in the window. */
  snap?(offset: number): number
  /** The slowest the ease moves, in px per ms. */
  minSpeed?(): number
}
export type WheelInput = WheelLike & {
  ctrlKey: boolean
  shiftKey?: boolean
  altKey?: boolean
  metaKey?: boolean
  clientX?: number
  clientY?: number
  cancelable: boolean
  defaultPrevented: boolean
  timeStamp: number
  target: unknown
  preventDefault(): void
}
type Run = { current: number; target: number; written: number }
type Series = {
  box: WheelBox | null
  last: number
  x: number
  y: number
  keys: number
  sign: number
}

export function createSmoothWheel(env: WheelEnv, tau = SMOOTH_WHEEL_TAU) {
  const runs = new Map<WheelBox, Run>()
  let series: Series | null = null
  let frame = 0
  let last = 0

  const maxOf = (box: WheelBox) => Math.max(0, box.scrollHeight - box.clientHeight)
  // Whether the box can still move that way, counting where it is already going.
  function takes(box: WheelBox, delta: number) {
    const max = maxOf(box)
    if (max < 1) return false
    const run = runs.get(box)
    if (run && Math.sign(run.target - run.current) === Math.sign(delta))
      return true
    const from = run?.target ?? box.scrollTop
    return delta > 0 ? from < max - SNAP : from > SNAP
  }
  // The innermost box under the pointer that scrolls and takes the notch;
  // null where the browser would not scroll either.
  function scroller(start: unknown, delta: number): WheelBox | null {
    const root = env.root()
    for (
      let box = (start ?? null) as WheelBox | null;
      box;
      box = box.parentElement
    ) {
      const style = env.style(box)
      const scrolls =
        box === root || /^(auto|scroll|overlay)$/.test(style.overflowY)
      if (!scrolls || maxOf(box) < 1) continue
      if (takes(box, delta)) return box
      if (/^(contain|none)$/.test(style.overscrollY)) return null
    }
    return null
  }
  const keysOf = (event: WheelInput) =>
    (event.shiftKey ? 1 : 0) | (event.altKey ? 2 : 0) | (event.metaKey ? 4 : 0)
  function within(event: WheelInput, at: number, sign: number) {
    if (
      !series ||
      at - series.last >= SERIES_GAP ||
      keysOf(event) !== series.keys
    )
      return false
    if (
      Math.hypot(
        (event.clientX ?? 0) - series.x,
        (event.clientY ?? 0) - series.y,
      ) >= SERIES_SLOP
    )
      return false
    // A turn ends a series only when its first notch moved nothing.
    return series.box ? series.box.isConnected : sign === series.sign
  }
  function tick(now: number) {
    frame = 0
    const dt = now - last
    last = now
    for (const [box, run] of runs) {
      // Moved by anything else (the scrollbar, a key, a jump in the page): that wins.
      if (!box.isConnected || Math.abs(box.scrollTop - run.written) > 1) {
        runs.delete(box)
        continue
      }
      run.current = easeStep(
        run.current,
        run.target,
        dt,
        tau,
        env.minSpeed?.() ?? 0,
      )
      box.scrollTop = env.snap ? env.snap(run.current) : run.current
      run.written = box.scrollTop
      if (run.current === run.target) runs.delete(box)
    }
    if (runs.size) frame = env.frame(tick)
  }
  return {
    wheel(event: WheelInput) {
      if (event.defaultPrevented || !event.cancelable) return false
      if (
        event.ctrlKey ||
        event.deltaY === 0 ||
        Math.abs(event.deltaX) > Math.abs(event.deltaY) ||
        fromTouchpad(event)
      ) {
        series = null
        return false
      }
      const now = env.now()
      const at =
        event.timeStamp > 0 && event.timeStamp <= now ? event.timeStamp : now
      const sign = Math.sign(event.deltaY)
      if (series && within(event, at, sign)) series.last = at
      else
        series = {
          box: scroller(event.target, event.deltaY),
          last: at,
          x: event.clientX ?? 0,
          y: event.clientY ?? 0,
          keys: keysOf(event),
          sign,
        }
      const box = series.box
      if (!box) return false
      event.preventDefault()
      const run = runs.get(box)
      const target = Math.max(
        0,
        Math.min(
          maxOf(box),
          (run ? run.target : box.scrollTop) +
            wheelPixels(event, box.clientHeight),
        ),
      )
      if (run) run.target = target
      else if (Math.abs(target - box.scrollTop) < SNAP) return true
      else
        runs.set(box, {
          current: box.scrollTop,
          target,
          written: box.scrollTop,
        })
      if (!frame) {
        // The clock starts when the notch happened.
        last = at
        frame = env.frame(tick)
      }
      return true
    },
    stop() {
      runs.clear()
      series = null
      if (frame) env.cancel(frame)
      frame = 0
    },
  }
}

const PAD_PAUSE = 400

// A wheel listener on the window, even an idle one, makes Chromium redo the
// page's layers while anything scrolls, so it is attached only while the ease
// may act, and a touchpad takes it away until scrolling has been still for
// PAD_PAUSE.
function createWheelListener(io: {
  add(): void
  remove(): void
  watch(on: boolean): void
  later(callback: () => void, ms: number): number
  now(): number
}) {
  let wanted = false
  let listening = false
  let paused = false
  let last = 0
  function sync() {
    const on = wanted && !paused
    if (on === listening) return
    listening = on
    if (on) io.add()
    else io.remove()
  }
  function wait(ms: number) {
    io.later(() => {
      const rest = last + PAD_PAUSE - io.now()
      if (rest > 0) return wait(rest)
      paused = false
      io.watch(false)
      sync()
    }, ms)
  }
  return {
    set(value: boolean) {
      wanted = value
      sync()
    },
    pad() {
      last = io.now()
      if (!paused) {
        paused = true
        io.watch(true)
        wait(PAD_PAUSE)
      }
      sync()
    },
    moved() {
      if (paused) last = io.now()
    },
  }
}

let installed: ReturnType<typeof createSmoothWheel> | null = null
let enabled = true
let refresh = () => {}

/** Follows the app's «Космический фон и анимации»: off stops any easing and removes the listener. */
export function setSmoothWheelEnabled(value: boolean) {
  enabled = value
  refresh()
}

/** Another screen: nothing keeps easing on content that is no longer there. */
export function stopSmoothWheel() {
  installed?.stop()
}

/** Installed once for every scrolling box of the window. */
export function installSmoothWheel() {
  if (installed || typeof window === 'undefined') return () => {}
  const smooth = createSmoothWheel({
    style(box) {
      const style = getComputedStyle(box as unknown as Element)
      return {
        overflowY: style.overflowY,
        overscrollY: style.overscrollBehaviorY,
      }
    },
    root: () => document.scrollingElement as unknown as WheelBox | null,
    frame: (callback) => requestAnimationFrame(callback),
    cancel: (id) => cancelAnimationFrame(id),
    now: () => performance.now(),
    // Chromium keeps a box's scroll offset in whole CSS pixels, and at 125 % one
    // is 1.25 device pixels: each step drew the page at another sub-pixel phase,
    // so the glass and small text shimmered. Steps of scrollUnit keep the phase.
    snap: (offset) => {
      const unit = scrollUnit(window.devicePixelRatio || 1)
      return Math.round(offset / unit) * unit
    },
    // In such steps the ease's slow tail moved one step every few frames, a
    // judder at its end: it goes on at one step a frame at 60 Hz until it stops.
    minSpeed: () => scrollUnit(window.devicePixelRatio || 1) * 0.06,
  })
  installed = smooth
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  const wheel = (event: WheelEvent) => {
    if (fromTouchpad(event)) listener.pad()
    else smooth.wheel(event)
  }
  const moved = () => listener.moved()
  // Not passive: a notch the ease takes must not scroll by itself too.
  const listener = createWheelListener({
    add: () => window.addEventListener('wheel', wheel, { passive: false }),
    remove: () => window.removeEventListener('wheel', wheel),
    watch: (on) =>
      on
        ? document.addEventListener('scroll', moved, {
            capture: true,
            passive: true,
          })
        : document.removeEventListener('scroll', moved, { capture: true }),
    later: (callback, ms) => window.setTimeout(callback, ms),
    now: () => performance.now(),
  })
  refresh = () => {
    const on = enabled && !reduced.matches
    if (!on) smooth.stop()
    listener.set(on)
  }
  const stop = () => smooth.stop()
  reduced.addEventListener('change', refresh)
  window.addEventListener('pointerdown', stop, true)
  window.addEventListener('keydown', stop, true)
  refresh()
  return () => {
    smooth.stop()
    listener.set(false)
    reduced.removeEventListener('change', refresh)
    window.removeEventListener('pointerdown', stop, true)
    window.removeEventListener('keydown', stop, true)
    refresh = () => {}
    installed = null
  }
}
