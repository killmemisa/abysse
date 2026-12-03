import { useEffect, useRef, type CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'

import { Switch } from '@/components/base'
import { GlassTunerRow } from '@/components/orbita/glass-tuner'
import { OrbitaSelect } from '@/components/orbita/orbita-select'
import {
  SettingItem,
  SettingList,
} from '@/components/setting/mods/setting-comp'
import { useVerge } from '@/hooks/use-verge'
import { showNotice } from '@/services/notice-service'

import {
  previewAppearance,
  SCENE_BRIGHTNESS,
  STYLES,
  styleTone,
  useAppearance,
  type AbysseStyle,
  type Appearance,
} from './appearance'
import { monoAccentColor, themeSwatch } from './appearance-palette'
import {
  setSidebarStyle,
  useSidebarStyle,
  type SidebarStyle,
} from './sidebar-style'

// The six theme colors of the Orbita stand as hue and lightness; the app keeps
// saturation at 100 %, so they come out a little brighter than on the stand.
const PRESETS = [
  ['amethyst', 272, 74],
  ['ice', 196, 72],
  ['roseQuartz', 328, 76],
  ['amber', 32, 70],
  ['emerald', 158, 62],
  ['cobalt', 226, 72],
] as const

const STYLE_LABELS = {
  standard: 'settings.orbita.look.style.standard',
  monochrome: 'settings.orbita.look.style.monochrome',
} as const

type RangeKey =
  | 'abysse_theme_hue'
  | 'abysse_theme_lightness'
  | 'abysse_cosmic_depth'
  | 'abysse_scene_brightness'

export function AppearanceSettings() {
  const { t } = useTranslation()
  const appearance = useAppearance()
  const sidebarStyle = useSidebarStyle()
  const { patchVerge } = useVerge()
  // Shown but not saved yet: a slider being moved, and saves on their way. The
  // controls stay enabled (saves queue in patchVerge); the preview lasts until
  // the save that carries the latest change lands, so nothing flips back.
  const pendingRef = useRef<Partial<Appearance> | null>(null)
  useEffect(() => () => previewAppearance(null), [])
  const change = (patch: Partial<Appearance>) => {
    pendingRef.current = { ...pendingRef.current, ...patch }
    previewAppearance(pendingRef.current)
  }
  const save = async (patch?: Partial<Appearance>) => {
    if (patch) change(patch)
    const changes = pendingRef.current
    if (!changes) return
    try {
      await patchVerge(changes)
    } catch (error) {
      showNotice.error(error)
    } finally {
      if (pendingRef.current === changes) {
        pendingRef.current = null
        previewAppearance(null)
      }
    }
  }
  const range = (
    key: RangeKey,
    label: string,
    min: number,
    max: number,
    step = 1,
  ) => {
    const value = appearance[key]
    const fill = `${(((value - min) / (max - min)) * 100).toFixed(1)}%`
    return (
      <div className="control-wide">
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          aria-label={label}
          value={value}
          className={
            key === 'abysse_theme_hue'
              ? 'hue'
              : key === 'abysse_theme_lightness'
                ? 'light'
                : undefined
          }
          style={{ '--fill': fill } as CSSProperties}
          onChange={(event) => change({ [key]: Number(event.target.value) })}
          onPointerUp={() => void save()}
          onPointerCancel={() => void save()}
          onKeyUp={() => void save()}
          onBlur={() => void save()}
        />
        <span className="range-out">
          {Math.round(
            value *
              (key === 'abysse_cosmic_depth' ||
              key === 'abysse_scene_brightness'
                ? 100
                : 1),
          )}
          {key === 'abysse_theme_hue' ? '°' : '%'}
        </span>
      </div>
    )
  }
  const copy = (label: string, hint: string) => (
    <span className="srow-set-copy">
      <strong>{label}</strong>
      <small>{hint}</small>
    </span>
  )
  const hue = appearance.abysse_theme_hue
  const lightness = appearance.abysse_theme_lightness
  // In Dreamcore the same colour is a light accent over white: its swatches show that tint.
  const { mono } = styleTone(appearance.abysse_style)
  const swatch = (swatchHue: number, swatchLightness: number) =>
    mono
      ? monoAccentColor(swatchHue, swatchLightness)
      : themeSwatch(swatchHue, swatchLightness)
  return (
    <>
      <SettingList>
        <SettingItem
          label={t('settings.orbita.look.style.title')}
          secondary={t('settings.orbita.look.style.hint')}
        >
          <OrbitaSelect<AbysseStyle>
            label={t('settings.orbita.look.style.title')}
            value={appearance.abysse_style}
            options={STYLES.map((value) => ({
              value,
              label: t(STYLE_LABELS[value]),
            }))}
            onChange={(value) => void save({ abysse_style: value })}
          />
        </SettingItem>
        {mono && (
          <div className="srow-set is-wide">
            {copy(
              t('settings.orbita.look.brightness'),
              t('settings.orbita.look.brightnessHint'),
            )}
            {range(
              'abysse_scene_brightness',
              t('settings.orbita.look.brightness'),
              SCENE_BRIGHTNESS.min,
              SCENE_BRIGHTNESS.max,
              0.05,
            )}
          </div>
        )}
        <div className="srow-set is-wide">
              {copy(
                t(
                  mono
                    ? 'settings.orbita.look.accent'
                    : 'settings.orbita.look.color',
                ),
                t(
                  mono
                    ? 'settings.orbita.look.accentHint'
                    : 'settings.orbita.look.colorHint',
                ),
              )}
              <span
                className="swatch-dot"
                aria-hidden="true"
                style={{ background: swatch(hue, lightness) }}
              />
              <div
                className="swatches"
                role="group"
                aria-label={t('settings.orbita.look.presets')}
              >
                {PRESETS.map(([id, presetHue, presetLightness]) => {
                  const name = t(`settings.orbita.look.${id}`)
                  const active =
                    hue === presetHue && lightness === presetLightness
                  return (
                    <button
                      key={id}
                      type="button"
                      className={`swatch${active ? ' is-active' : ''}`}
                      style={
                        {
                          '--c': swatch(presetHue, presetLightness),
                        } as CSSProperties
                      }
                      aria-label={name}
                      aria-pressed={active}
                      title={name}
                      onClick={() =>
                        void save({
                          abysse_theme_hue: presetHue,
                          abysse_theme_lightness: presetLightness,
                        })
                      }
                    />
                  )
                })}
              </div>
              {range(
                'abysse_theme_hue',
                t('settings.orbita.look.color'),
                0,
                360,
              )}
            </div>
            <div className="srow-set is-wide">
              {copy(
                t('settings.orbita.look.lightness'),
                t('settings.orbita.look.lightnessHint'),
              )}
              {range(
                'abysse_theme_lightness',
                t('settings.orbita.look.lightness'),
                42,
                82,
              )}
            </div>
        <SettingItem
          label={t('settings.orbita.look.sidebar.title')}
          secondary={t('settings.orbita.look.sidebar.hint')}
        >
          <OrbitaSelect<SidebarStyle>
            label={t('settings.orbita.look.sidebar.title')}
            value={sidebarStyle}
            options={[
              {
                value: 'glass',
                label: t('settings.orbita.look.sidebar.glass'),
              },
              {
                value: 'solid',
                label: t('settings.orbita.look.sidebar.solid'),
              },
            ]}
            onChange={setSidebarStyle}
          />
        </SettingItem>
        <GlassTunerRow />
      </SettingList>
      <SettingList>
        <SettingItem
          label={t('settings.orbita.look.cosmic')}
          secondary={t('settings.orbita.look.cosmicHint')}
        >
          <Switch
            checked={appearance.abysse_cosmic_enabled}
            slotProps={{
              input: { 'aria-label': t('settings.orbita.look.cosmic') },
            }}
            onChange={(_, value) => void save({ abysse_cosmic_enabled: value })}
          />
        </SettingItem>
        <div className="srow-set is-wide">
          {copy(
            t('settings.orbita.look.depth'),
            t('settings.orbita.look.depthHint'),
          )}
          {range(
            'abysse_cosmic_depth',
            t('settings.orbita.look.depth'),
            0,
            1.5,
            0.05,
          )}
        </div>
        <SettingItem
          label={t('settings.orbita.look.cursor')}
          secondary={t('settings.orbita.look.cursorHint')}
        >
          <Switch
            checked={appearance.abysse_custom_cursor}
            slotProps={{
              input: { 'aria-label': t('settings.orbita.look.cursor') },
            }}
            onChange={(_, value) => void save({ abysse_custom_cursor: value })}
          />
        </SettingItem>
      </SettingList>
    </>
  )
}
