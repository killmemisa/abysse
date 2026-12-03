import { alpha, createTheme, type Shadows } from '@mui/material'
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow'
import { useEffect, useMemo } from 'react'

import {
  ABYSSE_FONT,
  muiAccent,
  styleTone,
  useAppearance,
} from '@/components/abysse/appearance'
import { cursorStyleString } from '@/components/abysse/appearance-cursor'
import {
  monochromeVars,
  themeVars,
} from '@/components/abysse/appearance-palette'
import { withAbysseComponents } from '@/components/abysse/mui-theme'
import { useSetThemeMode } from '@/services/states'

// Dreamcore's MUI palette: one muted rose stands for errors and warnings, so a
// problem still reads at a glance without a second colour in the interface.
const MONO_PALETTE = {
  mode: 'dark',
  primary: { main: '#eceef3' },
  secondary: { main: '#ffffff' },
  info: { main: '#c4c9d3' },
  error: { main: '#e2a3ab' },
  warning: { main: '#e7c8c3' },
  success: { main: '#ffffff' },
  text: { primary: '#f1f2f5', secondary: '#b2b6bf' },
  background: { default: '#0e0f12', paper: '#17181c' },
} as const

export const useCustomTheme = () => {
  const {
    abysse_theme_hue: hue,
    abysse_theme_lightness: lightness,
    abysse_custom_cursor: cursor,
    abysse_cosmic_enabled: motion,
    abysse_style: style,
  } = useAppearance()
  const { mono } = styleTone(style)
  // Both styles are dark.
  const mode = 'dark'
  const setMode = useSetThemeMode()
  useEffect(() => {
    setMode(mode)
    void getCurrentWebviewWindow().setTheme(mode).catch(console.error)
  }, [setMode, mode])
  const theme = useMemo(
    () =>
      withAbysseComponents(
        createTheme({
          breakpoints: {
            values: { xs: 0, sm: 650, md: 900, lg: 1200, xl: 1536 },
          },
          palette: mono
            ? MONO_PALETTE
            : {
                mode: 'dark',
                primary: { main: muiAccent(hue, lightness) },
                secondary: {
                  main: muiAccent(hue, Math.min(lightness + 16, 92)),
                },
                info: { main: '#a6badf' },
                // The Orbita tokens (orbita.css), so windows read like the pages.
                error: { main: '#ff8597' },
                warning: { main: '#f5c57e' },
                success: { main: '#7fe3b6' },
                text: { primary: '#f3eefa', secondary: '#b0a8c0' },
                background: { default: '#101014', paper: '#19171f' },
              },
          typography: { fontFamily: ABYSSE_FONT },
          shadows: Array(25).fill('none') as Shadows,
        }),
      ),
    [hue, lightness, mono],
  )
  useEffect(() => {
    const root = document.documentElement
    // Monochrome-only variables must not outlive a switch back to the standard style.
    if (!mono) {
      for (const name of [
        '--theme-sat',
        '--mono-accent',
        '--mono-accent-glow',
        '--mono-accent-soft',
        '--mono-accent-faint',
        '--mono-accent-deep',
        '--mono-accent-pale',
      ])
        root.style.removeProperty(name)
    }
    const vars = {
      ...(mono
        ? monochromeVars(hue, lightness)
        : themeVars(hue, lightness)),
      '--abysse-font-family': ABYSSE_FONT,
      '--divider-color': mono ? '#2a2b31' : '#2c2b32',
      '--background-color': mono ? '#0e0f12' : '#101014',
      '--selection-color': theme.palette.primary.main,
      '--primary-main': theme.palette.primary.main,
      '--background-color-alpha': alpha(theme.palette.primary.main, 0.1),
      '--window-border-color': 'transparent',
      '--scroller-color': 'var(--abysse-scrollbar)',
    }
    Object.entries(vars).forEach(([key, value]) =>
      root.style.setProperty(key, value),
    )
    root.dataset.abysseTheme = mode
    root.dataset.abysseStyle = mono ? 'monochrome' : 'standard'
    root.dataset.motion = motion ? 'full' : 'reduced'
    root.style.removeProperty('--app-cursor-default')
    root.style.removeProperty('--app-cursor-pointer')
    if (cursor) {
      const style = document.createElement('span').style
      style.cssText = cursorStyleString(true, hue, lightness)
      for (const key of ['--app-cursor-default', '--app-cursor-pointer'])
        root.style.setProperty(key, style.getPropertyValue(key))
    }
  }, [hue, lightness, cursor, motion, theme, mono])
  return { theme }
}
