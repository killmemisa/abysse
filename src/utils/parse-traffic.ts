import i18n from 'i18next'

const DEFAULT_UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB', 'EB', 'ZB', 'YB']
const UNITS: Record<string, readonly string[]> = {
  ru: ['Б', 'КБ', 'МБ', 'ГБ', 'ТБ', 'ПБ', 'ЭБ', 'ЗБ', 'ИБ'],
}
const PER_SECOND: Record<string, string> = { ru: '/с' }
// Interface language codes that are not BCP 47 tags.
const LOCALES: Record<string, string> = {
  jp: 'ja',
  zh: 'zh-CN',
  zhtw: 'zh-TW',
}

const language = () => i18n.resolvedLanguage || i18n.language || 'en'

const parseTraffic = (num?: number) => {
  if (typeof num !== 'number') return ['NaN', '']
  const lang = language()
  const units = UNITS[lang] ?? DEFAULT_UNITS
  const exp =
    num < 1 ? 0 : Math.min(Math.floor(Math.log2(num) / 10), units.length - 1)
  const dat = num / Math.pow(1024, exp)
  // Bytes are whole: «0,00 Б/с» read as a measurement error.
  const ret = new Intl.NumberFormat(
    LOCALES[lang] ?? lang,
    exp === 0 || Math.round(dat) >= 1000
      ? { maximumFractionDigits: 0 }
      : { minimumSignificantDigits: 3, maximumSignificantDigits: 3 },
  ).format(dat)

  return [ret, units[exp]]
}

/** The per-second suffix for a traffic rate in the interface language. */
export const perSecond = () => PER_SECOND[language()] ?? '/s'

export default parseTraffic
