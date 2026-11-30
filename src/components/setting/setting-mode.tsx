import { useLockFn } from 'ahooks'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { BaseConfig } from 'tauri-plugin-mihomo-api'

import { Segmented } from '@/components/orbita/segmented'
import {
  useAppRefreshers,
  useClashConfigData,
} from '@/providers/app-data-context'
import { patchClashMode } from '@/services/cmds'
import { mutate } from '@/services/mutate'
import { showNotice } from '@/services/notice-service'
import { setCacheData } from '@/services/query-client'

import { SettingItem } from './mods/setting-comp'

const MODES = ['rule', 'global', 'direct'] as const
type Mode = (typeof MODES)[number]
const LABELS = {
  rule: 'settings.orbita.mode.rule',
  global: 'settings.orbita.mode.global',
  direct: 'settings.orbita.mode.direct',
} as const

export function SettingMode() {
  const { t } = useTranslation()
  const { clashConfig } = useClashConfigData()
  const { refreshClashConfig } = useAppRefreshers()
  const [optimistic, setOptimistic] = useState<Mode | null>(null)
  const reported = clashConfig?.mode?.toLowerCase()
  // Without a core answer no mode is marked as the current one.
  const mode =
    optimistic ?? MODES.find((candidate) => candidate === reported) ?? null

  const change = useLockFn(async (next: Mode) => {
    if (next === mode) return
    setOptimistic(next)
    try {
      await mutate(() => patchClashMode(next), {
        id: 'patch-clash-mode',
        errorNotice: false,
      })
    } catch (error) {
      setOptimistic(null)
      showNotice.error(error)
      return
    }
    // Write through the live cache to avoid flashing the old mode during refetch.
    setCacheData<BaseConfig>(['getClashConfig'], (old) =>
      old ? { ...old, mode: next } : old,
    )
    await refreshClashConfig().catch(() => {})
    setOptimistic(null)
  })

  return (
    <SettingItem
      label={t('settings.orbita.mode.title')}
      secondary={t('settings.orbita.mode.hint')}
    >
      <Segmented
        label={t('settings.orbita.mode.title')}
        value={mode}
        options={MODES.map((value) => ({ value, label: t(LABELS[value]) }))}
        onChange={(next) => void change(next)}
      />
    </SettingItem>
  )
}
