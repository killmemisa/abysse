import { useSyncExternalStore } from 'react'

import { useVerge } from '@/hooks/use-verge'

import { applyGlassTuning } from './appearance-glass'
import {
  MONO_DEFAULT_HUE,
  normalizeHue,
  normalizeThemeLightness,
} from './appearance-palette'

// The layout loads this module at startup, so the saved glass is on the root
// before the first frame.
applyGlassTuning()

export const STYLES = ['standard', 'monochrome'] as const
export type AbysseStyle = (typeof STYLES)[number]

export type Appearance = {
  abysse_theme_hue: number
  abysse_theme_lightness: number
  abysse_cosmic_enabled: boolean
  abysse_cosmic_depth: number
  abysse_custom_cursor: boolean
  abysse_style: AbysseStyle
  abysse_scene_brightness: number
}

/** How far Dreamcore's scene light can be dimmed, and its full strength. */
export const SCENE_BRIGHTNESS = { min: 0.4, max: 1 } as const

/** What a style changes: Dreamcore (`monochrome`) runs on white light. */
export function styleTone(style: AbysseStyle) {
  return { mono: style !== 'standard' }
}

let preview: Partial<Appearance> | null = null
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function previewAppearance(value: Partial<Appearance> | null) {
  preview = value
  listeners.forEach((listener) => listener())
}

export function normalizeAppearance(value?: IVergeConfig): Appearance {
  const depth = value?.abysse_cosmic_depth
  // The light variant of earlier versions is Dreamcore now.
  const saved =
    value?.abysse_style === 'monochrome-light' ? 'monochrome' : value?.abysse_style
  const style = STYLES.find((name) => name === saved) ?? 'standard'
  const brightness = value?.abysse_scene_brightness
  return {
    // Until a colour is chosen, monochrome's accent is lavender.
    abysse_theme_hue: normalizeHue(
      value?.abysse_theme_hue,
      style === 'standard' ? undefined : MONO_DEFAULT_HUE,
    ),
    abysse_theme_lightness: normalizeThemeLightness(
      value?.abysse_theme_lightness,
    ),
    abysse_cosmic_enabled: value?.abysse_cosmic_enabled ?? true,
    abysse_cosmic_depth:
      typeof depth === 'number' && Number.isFinite(depth)
        ? Math.max(0, Math.min(1.5, depth))
        : 1,
    abysse_custom_cursor: value?.abysse_custom_cursor ?? true,
    abysse_style: style,
    abysse_scene_brightness:
      typeof brightness === 'number' && Number.isFinite(brightness)
        ? Math.max(
            SCENE_BRIGHTNESS.min,
            Math.min(SCENE_BRIGHTNESS.max, brightness),
          )
        : SCENE_BRIGHTNESS.max,
  }
}

export function useAppearance() {
  const { verge } = useVerge()
  const draft = useSyncExternalStore(subscribe, () => preview)
  return normalizeAppearance({ ...verge, ...draft })
}

export const ABYSSE_FONT =
  '"Abysse Inter", ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'

// MUI's color utilities expect comma-separated HSL, unlike native CSS.
export const muiAccent = (hue: number, lightness: number) =>
  `hsl(${hue}, 100%, ${lightness}%)`
