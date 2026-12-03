export type ScenePoint = { lat: number; lon: number }
export type SceneServer = ScenePoint & { code: string }
export type SceneShot =
  | 'intro'
  | 'home'
  | 'picker'
  | 'profiles'
  | 'routing'
  | 'connections'
  | 'logs'
  | 'settings'
export type SceneConnection = 'off' | 'connecting' | 'on' | 'disconnecting'
export type ScenePlanetStyle = 'atlas' | 'night' | 'contour'
export type SceneArc = { alpha: number; draw0: number; draw1: number }

export type SceneLook = {
  day: number
  lights: number
  atmo: number
  coast: number
  coastStyle: 'steady' | 'shimmer' | 'neon'
  bump: number
  glint: number
  size: number
  spin: number
  stars: number
  nebula: number
  twinkle: number
  camSpeed: number
  orbit: number
  spaceLens: 'rigid' | 'delay'
  lensDepth: number
}

/** A point of the globe on screen, in the canvas's CSS pixels. */
export type SceneProjection = {
  x: number
  y: number
  /** 1 while the point faces the camera, fading to 0 at the edge of the disc and behind it. */
  visible: number
}

export class SpaceEngine {
  constructor(
    canvas: HTMLCanvasElement,
    options?: { reducedMotion?: boolean; animated?: boolean; depth?: number },
  )
  ready: boolean
  shotName: SceneShot
  /** Camera springs; the app only settles the start-up exposure. */
  cam: { exposure: { snap(value: number): void } }
  setPaused(paused: boolean): void
  /** Whether the window is in front: about 60 frames a second there, 30 behind other windows. */
  setFocused(focused: boolean): void
  on(event: 'ready' | 'frame', listener: (engine: SpaceEngine) => void): void
  off(event: 'ready' | 'frame', listener: (engine: SpaceEngine) => void): void
  destroy(): void
  setStage(rect: {
    left: number
    top: number
    width: number
    height: number
  }): void
  /** The home column's right edge in stage pixels: the home shot keeps its planet clear of it. */
  setHomeInset(right: number | null): void
  setPointer(x: number, y: number, inside?: boolean): void
  setMotion(motion: {
    reduced?: boolean
    animated?: boolean
    depth?: number
  }): void
  setLook(look: Partial<SceneLook>): void
  setSmoke(smoke: {
    radius?: number
    force?: number
    lifetime?: number
    curl?: number
  }): void
  setAccent(hex: string, immediate?: boolean): void
  /** The monochrome style's accent: a light tint in its glow, flares and marks. */
  setTint(hex: string): void
  setStyle(name: ScenePlanetStyle): void
  /** The Dreamcore (monochrome) style's scene. */
  setTone(tone: { mono?: boolean }, options?: { instant?: boolean }): void
  /** Dreamcore's brightness setting, 0.4 to 1: how much of the scene's light reaches the screen. */
  setBrightness(level: number): void
  setShot(name: SceneShot, options?: { instant?: boolean }): void
  /** Where the user is; null draws no point and no route from it. */
  setOrigin(origin: ScenePoint | null): void
  setServers(servers: SceneServer[]): void
  setServer(server: SceneServer | null, options?: { animate?: boolean }): void
  /** Exit countries of the other routes in use: outlined like the server's, weaker. */
  setRoutes(codes: string[]): void
  setHover(code: string | null): void
  setConnection(phase: SceneConnection): void
  zoomBy(deltaY: number): void
  focusCountry(lat: number, lon: number): void
  beginDrag(): void
  drag(dx: number, dy: number): void
  endDrag(): void
  spawnTraffic(code: string): void
  pick(x: number, y: number): { hit: boolean; lat?: number; lon?: number } | null
  project(lat: number, lon: number, alt?: number): SceneProjection | null
  addArc(
    from: ScenePoint,
    to: ScenePoint,
    options?: {
      style?: number
      draw0?: number
      draw1?: number
      alpha?: number
    },
  ): SceneArc
  removeArc(arc: SceneArc): void
  tween(
    target: object,
    key: string,
    to: number,
    duration: number,
    easing?: (t: number) => number,
    delay?: number,
    done?: () => void,
  ): void
}

export function geoPoint(lat: number, lon: number): [number, number, number]
export const SHOTS: Record<SceneShot, unknown>
