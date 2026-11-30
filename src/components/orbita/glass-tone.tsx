import { useMemo } from 'react'

import { useAppearance } from '@/components/abysse/appearance'
import { monoAccent } from '@/components/abysse/appearance-palette'

/** The brightness the text on a glass panel can stand on, as relative luminance. */
const GLASS_TONE_LIGHT = 0.08
const linear = (channel: number) =>
  channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4

/** How the monochrome glass passes the scene behind the sidebar and the home screen's two panels
    (monochrome.css), a curve for each of red, green and blue, thirty-three steps from black to
    white. Each follows the scene in the dark, as through a dark clear glass, and levels out at a
    height of its own. Together the heights are the accent, deepened, at the brightness the text
    can stand on: so what is bright behind the glass glows through it in the accent and never
    turns grey. */
function monoGlassTone(
  hue: number | string | null | undefined,
  lightness: number | string | null | undefined,
) {
  const accent = monoAccent(hue, lightness, false)
  const chroma =
    (1 - Math.abs((2 * accent.lightness) / 100 - 1)) * (accent.saturation / 100)
  const side = (shift: number) => {
    const k = (shift + accent.hue / 30) % 12
    return (
      accent.lightness / 100 -
      (chroma / 2) * Math.max(-1, Math.min(k - 3, 9 - k, 1))
    )
  }
  const rgb = [side(0), side(8), side(4)]
  const top = Math.max(...rgb)
  const deep = rgb.map((channel) => (channel / top) ** 1.5)
  const light = (level: number) =>
    0.2126 * linear(deep[0] * level) +
    0.7152 * linear(deep[1] * level) +
    0.0722 * linear(deep[2] * level)
  let low = 0.1
  let high = 1
  for (let step = 0; step < 20; step++) {
    const level = (low + high) / 2
    if (light(level) > GLASS_TONE_LIGHT) high = level
    else low = level
  }
  return deep.map((channel) => {
    const height = channel * low
    return Array.from({ length: 33 }, (_, step) => {
      const scene = step / 32
      return (
        height *
        Math.tanh((0.92 * scene) / height) *
        (0.84 + 0.2 * scene)
      ).toFixed(4)
    }).join(' ')
  })
}

/** The filter itself. It stands in the shell, as the sidebar's glass is on every page. */
export function MonoGlassTone() {
  const appearance = useAppearance()
  const tone = useMemo(
    () =>
      monoGlassTone(
        appearance.abysse_theme_hue,
        appearance.abysse_theme_lightness,
      ),
    [appearance.abysse_theme_hue, appearance.abysse_theme_lightness],
  )
  return (
    <svg
      width="0"
      height="0"
      style={{ position: 'absolute' }}
      aria-hidden="true"
    >
      <defs>
        <filter id="mono-glass-tone" colorInterpolationFilters="sRGB">
          <feComponentTransfer>
            <feFuncR type="table" tableValues={tone[0]} />
            <feFuncG type="table" tableValues={tone[1]} />
            <feFuncB type="table" tableValues={tone[2]} />
          </feComponentTransfer>
        </filter>
      </defs>
    </svg>
  )
}
