import { useSyncExternalStore } from 'react'

/**
 * The glass of the Orbita screens in the stand's own terms: its «Стекло»
 * section and the dimming of the scene on the tabs. Kept on this computer
 * only; the verge config has no such fields.
 */
export type GlassTuning = {
  /** Panel density, %. */
  glass: number
  /** Blur under the glass, px. */
  blur: number
  /** Highlights on the rims, %. */
  spec: number
  /** Refraction of the liquid glass: connect button, server card and list, %. */
  refract: number
  /** Dimming of the scene behind the panels on every tab but Home, %. */
  dim: number
}

/** The default look, which orbita.css falls back to. */
const GLASS_DEFAULTS: Readonly<GlassTuning> = {
  glass: 30,
  blur: 34,
  spec: 41,
  refract: 0,
  dim: 50,
}

/** The stand's slider ranges. */
export const GLASS_RANGES: Readonly<
  Record<keyof GlassTuning, readonly [number, number]>
> = {
  glass: [30, 160],
  blur: [0, 40],
  spec: [0, 200],
  refract: [0, 200],
  dim: [0, 85],
}

// The root values the .orbita tokens read (orbita.css).
const ROOT_VARS: Record<
  keyof GlassTuning,
  [string, (value: number) => string]
> = {
  glass: ['--theme-glass-k', (value) => (value / 100).toFixed(2)],
  blur: ['--theme-glass-blur', (value) => `${value}px`],
  spec: ['--theme-spec', (value) => (value / 100).toFixed(2)],
  refract: ['--theme-refract', (value) => (value / 100).toFixed(2)],
  dim: ['--theme-dim', (value) => (value / 100).toFixed(2)],
}

const STORAGE_KEY = 'abysse-glass-tuning'
const KEYS = Object.keys(GLASS_DEFAULTS) as (keyof GlassTuning)[]

function normalize(value: unknown): GlassTuning {
  const source = (value && typeof value === 'object' ? value : {}) as Partial<
    Record<keyof GlassTuning, unknown>
  >
  const result = { ...GLASS_DEFAULTS }
  for (const key of KEYS) {
    const number = source[key]
    if (typeof number !== 'number' || !Number.isFinite(number)) continue
    const [min, max] = GLASS_RANGES[key]
    result[key] = Math.round(Math.min(max, Math.max(min, number)))
  }
  return result
}

function read(): GlassTuning {
  try {
    return normalize(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null'))
  } catch {
    return { ...GLASS_DEFAULTS }
  }
}

let current = read()
const listeners = new Set<() => void>()

function isDefaultGlass(value: GlassTuning) {
  return KEYS.every((key) => value[key] === GLASS_DEFAULTS[key])
}

/** Puts the values on the root; a value at its default is left to orbita.css. */
export function applyGlassTuning(value: GlassTuning = current) {
  const style = document.documentElement.style
  for (const key of KEYS) {
    const [name, css] = ROOT_VARS[key]
    if (value[key] === GLASS_DEFAULTS[key]) style.removeProperty(name)
    else style.setProperty(name, css(value[key]))
  }
}

export function setGlassTuning(patch: Partial<GlassTuning>) {
  current = normalize({ ...current, ...patch })
  applyGlassTuning()
  try {
    if (isDefaultGlass(current)) localStorage.removeItem(STORAGE_KEY)
    else localStorage.setItem(STORAGE_KEY, JSON.stringify(current))
  } catch {
    // Without storage the values last until the app closes.
  }
  for (const listener of listeners) listener()
}

export function resetGlassTuning() {
  setGlassTuning(GLASS_DEFAULTS)
}

export function subscribeGlassTuning(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getGlassTuning() {
  return current
}

export function useGlassTuning() {
  return useSyncExternalStore(subscribeGlassTuning, getGlassTuning)
}

/**
 * Refraction as a factor of the displacement maps' strength (none by
 * default), for the liquid glass of the home screen to scale its maps by.
 */
export function useGlassRefract() {
  return useSyncExternalStore(subscribeGlassTuning, () => current.refract / 100)
}
