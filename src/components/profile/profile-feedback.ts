import { sanitizeDiagnostic } from '@/services/frontend-diagnostics'

export function safeProfileText(value: string): string {
  return sanitizeDiagnostic(value).replace(
    /(["']?(?:x-hwid|hwid|device-id|api-key)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;}]+)/gi,
    '$1[redacted]',
  )
}

export function profileFailure(error: unknown): { code: string; detail: string } | string {
  if (typeof error === 'string') return safeProfileText(error)
  if (error instanceof Error) return safeProfileText(error.message)
  if (error && typeof error === 'object') {
    const { code, detail, message } = error as { code?: unknown; detail?: unknown; message?: unknown }
    if (typeof detail === 'string') {
      const text = safeProfileText(detail)
      return typeof code === 'string' && /^[A-Z][A-Z0-9_]*$/.test(code)
        ? { code, detail: text }
        : text
    }
    if (typeof message === 'string') return safeProfileText(message)
  }
  return 'shared.feedback.errors.operationFailed'
}
