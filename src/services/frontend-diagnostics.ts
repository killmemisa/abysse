import type { FrontendErrorSource } from '@/services/bindings'
import { logFrontendError } from '@/services/cmds'

export function sanitizeDiagnostic(value: string): string {
  return value
    .replace(/\b(?:Bearer|Basic)\s+[^\s,;}]+/gi, '[authorization]')
    .replace(
      /(?:https?|wss?|ss|vmess|vless|trojan|hysteria2?|tuic):\/\/[^\s<>"']+/gi,
      (url) => {
        // Preserve bundled stack locations, but never subscription URLs or credentials.
        if (/^https?:\/\/tauri\.localhost\/assets\//i.test(url)) {
          return url.split(/[?#]/)[0]
        }
        return '[url]'
      },
    )
    .replace(
      /(["']?(?:password|passwd|token|secret|uuid|authorization)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;}]+)/gi,
      '$1[redacted]',
    )
    .slice(0, 6000)
}

const recent = new Map<string, number>()
let periodStart = Date.now()
let reports = 0

export function reportFrontendError(
  source: FrontendErrorSource,
  error: unknown,
  context = '',
): void {
  // Avoid serializing arbitrary rejection objects, which may contain entire profiles.
  let detail = 'Unknown error'
  if (error instanceof Error) detail = error.stack || error.message
  else if (typeof error === 'string') detail = error
  else if (error && typeof error === 'object') {
    const failure = error as { message?: unknown; detail?: unknown }
    if (typeof failure.message === 'string') detail = failure.message
    else if (typeof failure.detail === 'string') detail = failure.detail
  }
  const message = sanitizeDiagnostic(`${context}\n${detail}`.trim())
  const now = Date.now()
  if (now - periodStart >= 60000) {
    periodStart = now
    reports = 0
    recent.clear()
  }
  const key = `${source}:${message}`
  if (reports >= 30 || now - (recent.get(key) ?? -Infinity) < 5000) return
  reports += 1
  recent.set(key, now)
  void logFrontendError(source, message).catch(() => {
    // Reporting must not generate another unhandled rejection during shutdown.
  })
}

if (typeof window !== 'undefined') {
  window.addEventListener('error', (event) => {
    reportFrontendError('window', event.error || event.message)
  })
  window.addEventListener('unhandledrejection', (event) => {
    reportFrontendError('promise', event.reason)
  })
}
