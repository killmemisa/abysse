const DEFAULT_HUE = 300
const DEFAULT_LIGHTNESS = 82
/** Monochrome's accent while no theme colour has been chosen: lavender. */
export const MONO_DEFAULT_HUE = 258

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value))
}

function hsl(hue: number, lightness: number, alpha?: number) {
  return alpha === undefined
    ? `hsl(${hue} 100% ${lightness}%)`
    : `hsl(${hue} 100% ${lightness}% / ${alpha})`
}

export function normalizeHue(
  value: number | string | null | undefined,
  fallback = DEFAULT_HUE,
) {
  const hue = Number(value ?? fallback)
  return Number.isFinite(hue) ? clamp(hue, 0, 360) : fallback
}

export function normalizeThemeLightness(
  value: number | string | null | undefined,
  fallback = DEFAULT_LIGHTNESS,
) {
  const lightness = Number(value ?? fallback)
  return Number.isFinite(lightness) ? clamp(lightness, 42, 82) : fallback
}

export function themePalette(
  hueValue: number | string | null | undefined,
  lightnessValue: number | string | null | undefined = DEFAULT_LIGHTNESS,
) {
  const hue = normalizeHue(hueValue)
  const main = normalizeThemeLightness(lightnessValue)
  return {
    hue,
    main,
    deep: clamp(main - 9, 36, 72),
    strong: clamp(main + 7, 48, 84),
    soft: clamp(main + 16, 58, 92),
    glow: clamp(main - 9, 36, 72),
  }
}

export function themeVars(
  hueValue: number | string | null | undefined,
  lightnessValue: number | string | null | undefined = DEFAULT_LIGHTNESS,
) {
  const palette = themePalette(hueValue, lightnessValue)
  return {
    '--theme-hue': `${palette.hue}`,
    '--theme-light': `${palette.main}%`,
    '--theme-light-deep': `${palette.deep}%`,
    '--theme-light-strong': `${palette.strong}%`,
    '--theme-light-soft': `${palette.soft}%`,
    '--theme-light-glow': `${palette.glow}%`,
    '--accent': hsl(palette.hue, palette.main),
    '--accent-2': hsl(palette.hue, palette.soft),
    '--accent-soft': hsl(palette.hue, palette.main, 0.15),
    '--border-violet': hsl(palette.hue, palette.main, 0.28),
    '--accent-glow': hsl(palette.hue, palette.main, 0.32),
    '--accent-glow-strong': hsl(palette.hue, palette.main, 0.58),
    '--accent-button-a': hsl(palette.hue, palette.strong, 0.96),
    '--accent-button-b': hsl(palette.hue, palette.deep, 0.92),
    '--scrollbar-thumb': hsl(palette.hue, palette.strong, 0.72),
    '--scrollbar-thumb-hover': hsl(palette.hue, palette.soft, 0.92),
  }
}

/**
 * Dreamcore's accent: the theme colour as a light tint over white. The lightness
 * setting runs from a clear accent to a pale one.
 */
export function monoAccent(
  hueValue: number | string | null | undefined,
  lightnessValue: number | string | null | undefined,
) {
  const hue = normalizeHue(hueValue, MONO_DEFAULT_HUE)
  const pale = (normalizeThemeLightness(lightnessValue) - 42) / 40
  return { hue, saturation: 100, lightness: 72 + 10 * pale }
}

/**
 * The accent as the interface shows it: a shade deeper than the scene's tint, so
 * that on a button's edge, a mark or a switch it reads as a colour.
 */
export function monoAccentColor(
  hueValue: number | string | null | undefined,
  lightnessValue: number | string | null | undefined,
  alpha?: number,
) {
  const tint = monoAccent(hueValue, lightnessValue)
  const hue = tint.hue
  const saturation = tint.saturation
  const lightness = tint.lightness - 6
  const body = `${hue} ${saturation.toFixed(1)}% ${lightness.toFixed(1)}%`
  return alpha === undefined ? `hsl(${body})` : `hsl(${body} / ${alpha})`
}

// Dreamcore: the main light is cold white on graphite; the theme colour is its
// accent. Same keys as themeVars, and the accent's own.
export function monochromeVars(
  hueValue?: number | string | null,
  lightnessValue?: number | string | null,
) {
  const accent = (alpha?: number) =>
    monoAccentColor(hueValue, lightnessValue, alpha)
  const tone = (lightness: number, alpha?: number) =>
    alpha === undefined
      ? `hsl(222 9% ${lightness}%)`
      : `hsl(222 9% ${lightness}% / ${alpha})`
  const main = 94
  return {
    '--theme-hue': '222',
    '--theme-sat': '9%',
    '--theme-light': `${main}%`,
    '--theme-light-deep': '82%',
    '--theme-light-strong': '98%',
    '--theme-light-soft': '99%',
    '--theme-light-glow': '86%',
    '--accent': tone(main),
    '--accent-2': tone(99),
    '--accent-soft': tone(main, 0.15),
    '--border-violet': tone(main, 0.28),
    '--accent-glow': tone(99, 0.32),
    '--accent-glow-strong': tone(99, 0.58),
    '--accent-button-a': tone(99, 0.96),
    '--accent-button-b': tone(86, 0.92),
    '--scrollbar-thumb': tone(80, 0.5),
    '--scrollbar-thumb-hover': tone(92, 0.7),
    '--mono-accent': accent(),
    '--mono-accent-glow': accent(0.6),
    '--mono-accent-soft': accent(0.26),
    '--mono-accent-faint': accent(0.12),
    // the ends of the accent's lightness setting
    '--mono-accent-deep': monoAccentColor(hueValue, 42),
    '--mono-accent-pale': monoAccentColor(hueValue, 82),
  }
}

export function themeStyleString(
  hueValue: number | string | null | undefined,
  lightnessValue: number | string | null | undefined = DEFAULT_LIGHTNESS,
) {
  return Object.entries(themeVars(hueValue, lightnessValue))
    .map(([name, color]) => `${name}:${color}`)
    .join(';')
}

export function themeSwatch(
  hueValue: number | string | null | undefined,
  lightnessValue: number | string | null | undefined = DEFAULT_LIGHTNESS,
) {
  const palette = themePalette(hueValue, lightnessValue)
  return hsl(palette.hue, palette.main)
}
