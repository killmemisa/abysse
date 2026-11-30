import i18n from 'i18next'

// Interface language codes that are not BCP 47 tags.
const LOCALES: Record<string, string> = {
  jp: 'ja',
  zh: 'zh-CN',
  zhtw: 'zh-TW',
}

/** A log line's time in the interface language: day and month, then a 24-hour clock. */
export function formatLogTime(value: Date | number | string = Date.now()) {
  const language = i18n.resolvedLanguage || i18n.language || 'en'
  return new Intl.DateTimeFormat(LOCALES[language] ?? language, {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(value))
}
