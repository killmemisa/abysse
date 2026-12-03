import dayjs from 'dayjs'
import { useCallback } from 'react'
import { useTranslation } from 'react-i18next'

import { localeOf, nodeLabel } from '@/components/orbita/countries'
import { serverLabel, useServerMarks } from '@/hooks/use-server-marks'

/** Settings → Tools, where every tool page leads back to. */
export const TOOLS_PATH = '/settings?section=tools'

const labels = new Map<string, string>()
/** nodeLabel, remembered: long lists ask for the same names on every render and search. */
export function cachedNodeLabel(name: string, language: string) {
  const key = `${language}\u0000${name}`
  let label = labels.get(key)
  if (label === undefined) {
    label = nodeLabel(name, language)
    if (labels.size > 5000) labels.clear()
    labels.set(key, label)
  }
  return label
}

/** Words the tool pages share: counts, route names, update times. */
export function useToolText() {
  const { t, i18n } = useTranslation()
  const language = i18n.resolvedLanguage || 'en'
  const marks = useServerMarks()
  const count = useCallback(
    (name: 'servers' | 'rules', value: number) => {
      const form = new Intl.PluralRules(localeOf(language)).select(value)
      // Languages read in English have plural forms English does not list.
      const key: string = i18n.exists(`tools.count.${name}.${form}`)
        ? `tools.count.${name}.${form}`
        : `tools.count.${name}.other`
      return t(key, { count: value })
    },
    [i18n, language, t],
  )
  const route = useCallback(
    (name: string) =>
      name === 'DIRECT'
        ? t('shared.routes.direct')
        : name === 'REJECT' || name === 'REJECT-DROP'
          ? t('shared.routes.reject')
          : serverLabel(name, language, marks, cachedNodeLabel),
    [language, marks, t],
  )
  const updated = useCallback(
    (time?: string | null) =>
      time && dayjs(time).isValid()
        ? t('tools.updated', { time: dayjs(time).fromNow() })
        : t('tools.neverUpdated'),
    [t],
  )
  return { t, language, count, route, updated }
}
