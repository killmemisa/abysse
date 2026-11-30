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
 * Monochrome's accent: the theme colour as a light tint over white. The lightness
 * setting runs from a clear accent to a pale one; the light variant takes a pastel.
 */
export function monoAccent(
  hueValue: number | string | null | undefined,
  lightnessValue: number | string | null | undefined,
  light: boolean,
) {
  const hue = normalizeHue(hueValue, MONO_DEFAULT_HUE)
  const pale = (normalizeThemeLightness(lightnessValue) - 42) / 40
  return light
    ? { hue, saturation: 64 - 16 * pale, lightness: 56 + 8 * pale }
    : { hue, saturation: 100, lightness: 72 + 10 * pale }
}

/**
 * The accent as the interface shows it: a shade deeper than the scene's tint, so
 * that on a button's edge, a mark or a switch it reads as a colour.
 */
export function monoAccentColor(
  hueValue: number | string | null | undefined,
  lightnessValue: number | string | null | undefined,
  light: boolean,
  alpha?: number,
) {
  const tint = monoAccent(hueValue, lightnessValue, light)
  const hue = tint.hue
  const saturation = light ? tint.saturation + 8 : tint.saturation
  const lightness = light ? tint.lightness - 2 : tint.lightness - 6
  const body = `${hue} ${saturation.toFixed(1)}% ${lightness.toFixed(1)}%`
  return alpha === undefined ? `hsl(${body})` : `hsl(${body} / ${alpha})`
}

// Monochrome: the main light is cold white on graphite, or graphite on the
// high-key white of the light variant; the theme colour is its accent. Same keys
// as themeVars, and the accent's own.
export function monochromeVars(
  light: boolean,
  hueValue?: number | string | null,
  lightnessValue?: number | string | null,
) {
  const accent = (alpha?: number) =>
    monoAccentColor(hueValue, lightnessValue, light, alpha)
  const tone = (lightness: number, alpha?: number) =>
    alpha === undefined
      ? `hsl(222 9% ${lightness}%)`
      : `hsl(222 9% ${lightness}% / ${alpha})`
  const main = light ? 18 : 94
  return {
    '--theme-hue': '222',
    '--theme-sat': '9%',
    '--theme-light': `${main}%`,
    '--theme-light-deep': `${light ? 10 : 82}%`,
    '--theme-light-strong': `${light ? 26 : 98}%`,
    '--theme-light-soft': `${light ? 34 : 99}%`,
    '--theme-light-glow': `${light ? 30 : 86}%`,
    '--accent': tone(main),
    '--accent-2': tone(light ? 34 : 99),
    '--accent-soft': tone(main, 0.15),
    '--border-violet': tone(main, 0.28),
    '--accent-glow': tone(light ? 30 : 99, 0.32),
    '--accent-glow-strong': tone(light ? 30 : 99, 0.58),
    '--accent-button-a': tone(light ? 26 : 99, 0.96),
    '--accent-button-b': tone(light ? 12 : 86, 0.92),
    '--scrollbar-thumb': tone(light ? 40 : 80, 0.5),
    '--scrollbar-thumb-hover': tone(light ? 30 : 92, 0.7),
    '--mono-accent': accent(),
    '--mono-accent-glow': accent(light ? 0.45 : 0.6),
    '--mono-accent-soft': accent(light ? 0.22 : 0.26),
    '--mono-accent-faint': accent(light ? 0.1 : 0.12),
    // the ends of the accent's lightness setting
    '--mono-accent-deep': monoAccentColor(hueValue, 42, light),
    '--mono-accent-pale': monoAccentColor(hueValue, 82, light),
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
