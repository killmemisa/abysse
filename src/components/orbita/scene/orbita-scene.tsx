import { getCurrentWindow } from '@tauri-apps/api/window'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react'

import { styleTone, useAppearance } from '@/components/abysse/appearance'
import { monoAccent } from '@/components/abysse/appearance-palette'

import {
  SpaceEngine,
  type SceneLook,
  type ScenePlanetStyle,
  type SceneShot,
} from './engine'
import { SceneContext } from './scene-context'

/** The planet and space as saved in the Orbita v2 stand. */
const LOOK: SceneLook = {
  day: 1.2,
  lights: 1,
  atmo: 1,
  coast: 1,
  coastStyle: 'shimmer',
  bump: 1,
  glint: 0,
  size: 1.25,
  spin: 1,
  stars: 1.97,
  nebula: 1.54,
  twinkle: 1.45,
  camSpeed: 1,
  orbit: 1,
  spaceLens: 'rigid',
  lensDepth: 84 / 55,
}
// The cursor does not stir the smoke: with no force its path pushes nothing and
// the fluid solver never runs. The clouds keep their own slow turn; the rest is
// the stand's tuning of the stir.
const SMOKE = { radius: 23, force: 0, lifetime: 3, curl: 88 }
/** The app's depth setting is 1 at the stand's saved 50 %. */
const DEPTH_AT_DEFAULT = 0.5

function hslToHex(hue: number, saturation: number, lightness: number) {
  const s = saturation / 100
  const l = lightness / 100
  const k = (n: number) => (n + hue / 30) % 12
  const a = s * Math.min(l, 1 - l)
  const f = (n: number) =>
    l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)))
  return `#${[f(0), f(8), f(4)]
    .map((x) =>
      Math.round(x * 255)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`
}

const motionQuery = () => window.matchMedia('(prefers-reduced-motion: reduce)')
const watchMotion = (notify: () => void) => {
  const query = motionQuery()
  query.addEventListener('change', notify)
  return () => query.removeEventListener('change', notify)
}

interface Props {
  shot: SceneShot
  planet?: ScenePlanetStyle
  children: ReactNode
}

/**
 * One continuous world behind every Orbita screen: screens are camera shots.
 * Renders the mockup's window layers and gives the engine to the screens.
 */
export function OrbitaScene({ shot, planet = 'atlas', children }: Props) {
  const appearance = useAppearance()
  const [engine, setEngine] = useState<SpaceEngine | null>(null)
  const [failed, setFailed] = useState(false)
  const systemReduced = useSyncExternalStore(
    watchMotion,
    () => motionQuery().matches,
  )
  const reduced = !appearance.abysse_cosmic_enabled || systemReduced
  const shotRef = useRef(shot)
  useEffect(() => {
    shotRef.current = shot
  }, [shot])
  // The sidebar can come after the scene (the first run opens on the service
  // setup without it): --side-w then changes with no resize, so every render
  // fits the stage again. Unchanged, it does nothing.
  const fitRef = useRef<(() => void) | null>(null)
  useLayoutEffect(() => {
    fitRef.current?.()
  })

  // The engine lives exactly as long as its canvas.
  const attach = useCallback((canvas: HTMLCanvasElement | null) => {
    const frame = canvas?.parentElement
    if (!canvas || !frame) return
    let created: SpaceEngine
    try {
      created = new SpaceEngine(canvas)
    } catch (error) {
      console.warn('[Orbita] Scene unavailable:', error)
      setFailed(true)
      return
    }
    created.setLook(LOOK)
    created.setSmoke(SMOKE)
    // The planet is in its place at once: no flight in from afar, no space fading up.
    let settled = false
    const settle = () => {
      if (settled) return
      settled = true
      created.setShot(shotRef.current, { instant: true })
      created.cam.exposure.snap(1)
    }
    created.on('ready', settle)
    const overdue = window.setTimeout(settle, 6000)
    // The canvas covers the stage, and under a glass sidebar also the sidebar:
    // the planet is framed in the stage, which begins at --side-w.
    let fitted = ''
    const fit = () => {
      const side =
        parseFloat(getComputedStyle(frame).getPropertyValue('--side-w')) || 0
      const key = `${side} ${frame.clientWidth} ${frame.clientHeight}`
      if (key === fitted) return
      fitted = key
      created.setStage({
        left: side,
        top: 0,
        width: frame.clientWidth - side,
        height: frame.clientHeight,
      })
    }
    fit()
    fitRef.current = fit
    const observer = new ResizeObserver(fit)
    observer.observe(frame)
    const move = (event: PointerEvent) => {
      const rect = frame.getBoundingClientRect()
      created.setPointer(event.clientX - rect.left, event.clientY - rect.top)
    }
    const leave = () =>
      created.setPointer(frame.clientWidth / 2, frame.clientHeight / 2, false)
    frame.addEventListener('pointermove', move, { passive: true })
    frame.addEventListener('pointerleave', leave)
    setEngine(created)
    return () => {
      fitRef.current = null
      window.clearTimeout(overdue)
      observer.disconnect()
      frame.removeEventListener('pointermove', move)
      frame.removeEventListener('pointerleave', leave)
      setEngine(null)
      created.destroy()
    }
  }, [])

  useEffect(() => {
    engine?.setMotion({
      animated: appearance.abysse_cosmic_enabled,
      reduced,
      depth: appearance.abysse_cosmic_depth * DEPTH_AT_DEFAULT,
    })
  }, [
    engine,
    reduced,
    appearance.abysse_cosmic_enabled,
    appearance.abysse_cosmic_depth,
  ])
  const { mono } = styleTone(appearance.abysse_style)
  useEffect(() => {
    engine?.setAccent(
      mono
        ? '#eef0f5'
        : hslToHex(
            appearance.abysse_theme_hue,
            100,
            appearance.abysse_theme_lightness,
          ),
    )
  }, [
    engine,
    mono,
    appearance.abysse_theme_hue,
    appearance.abysse_theme_lightness,
  ])
  // Monochrome's accent in the scene: the theme colour as a light tint.
  useEffect(() => {
    const tint = monoAccent(
      appearance.abysse_theme_hue,
      appearance.abysse_theme_lightness,
    )
    engine?.setTint(hslToHex(tint.hue, tint.saturation, tint.lightness))
  }, [engine, appearance.abysse_theme_hue, appearance.abysse_theme_lightness])
  // The window opens in its style; a later change of style eases over.
  const tonedRef = useRef<SpaceEngine | null>(null)
  useEffect(() => {
    if (!engine) return
    engine.setTone({ mono }, { instant: tonedRef.current !== engine })
    tonedRef.current = engine
  }, [engine, mono])
  // Dreamcore's brightness setting dims the scene's light; the standard style keeps it whole.
  useEffect(() => {
    engine?.setBrightness(appearance.abysse_scene_brightness)
  }, [engine, appearance.abysse_scene_brightness])
  useEffect(() => {
    engine?.setStyle(planet)
  }, [engine, planet])
  // Behind other windows the page rests as a minimized one does: the scene
  // sleeps once at rest and CSS motion ends at once (reduce-motion), so a still
  // window costs the graphics card nothing. Minimized or in the tray the page is
  // hidden and the scene stops: on Windows the main window tells WebView2 so
  // (webview_visibility.rs), which a hidden window alone does not.
  const [focused, setFocused] = useState(() => document.hasFocus())
  useEffect(() => {
    const onFocus = () => setFocused(true)
    const onBlur = () => setFocused(false)
    window.addEventListener('focus', onFocus)
    window.addEventListener('blur', onBlur)
    const unlisten = getCurrentWindow().onFocusChanged(({ payload }) =>
      setFocused(payload),
    )
    return () => {
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('blur', onBlur)
      void unlisten.then((stop) => stop())
    }
  }, [])
  useEffect(() => {
    engine?.setFocused(focused)
  }, [engine, focused])
  const flownRef = useRef(false)
  useEffect(() => {
    if (!engine) return
    // The app opens with the planet in place; later screens are flown to.
    engine.setShot(shot, { instant: !flownRef.current || reduced })
    flownRef.current = true
  }, [engine, shot, reduced])

  const page = shot === 'picker' ? 'home' : shot
  return (
    <div
      className={`window${failed ? ' no-webgl' : ''}${reduced || !focused ? ' reduce-motion' : ''}`}
      data-page={page}
    >
      <canvas ref={attach} id="space" aria-hidden="true" />
      <div className="space-fallback" aria-hidden="true" />
      <div className="scene-veil" aria-hidden="true" />
      <div className="scene-dim" aria-hidden="true" />
      <SceneContext value={engine}>{children}</SceneContext>
    </div>
  )
}
