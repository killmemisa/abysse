import { beforeEach, expect, test, vi } from 'vitest'

vi.mock('./cmds', () => ({ logFrontendError: vi.fn(async () => null) }))

import { logFrontendError } from './cmds'
import { reportFrontendError, sanitizeDiagnostic } from './frontend-diagnostics'

beforeEach(() => vi.clearAllMocks())

test('keeps bundled stack locations while removing credentials and subscription URLs', () => {
  const text = sanitizeDiagnostic(
    'Failed https://user:pass@example.com/sub/secret-id?token=abc ' +
      'password="secret password" token=hidden Authorization: Bearer abc123 ' +
      '\nat http://tauri.localhost/assets/app-123.js:7:42',
  )
  expect(text).toContain('http://tauri.localhost/assets/app-123.js:7:42')
  for (const secret of [
    'user:pass',
    'example.com',
    'secret-id',
    'abc',
    'secret password',
    'hidden',
    'abc123',
  ]) {
    expect(text).not.toContain(secret)
  }
})

test('logs the error detail without serializing profile data from rejected commands', () => {
  reportFrontendError('latency', {
    detail: 'Test connection refused',
    profile: { password: 'private-profile-data' },
  })
  expect(logFrontendError).toHaveBeenCalledWith('latency', 'Test connection refused')
})

test('deduplicates repeated render errors and tolerates a failed native logger', async () => {
  vi.mocked(logFrontendError).mockRejectedValueOnce(new Error('Window closed'))
  reportFrontendError('react', 'Repeated renderer failure')
  reportFrontendError('react', 'Repeated renderer failure')
  await Promise.resolve()
  expect(logFrontendError).toHaveBeenCalledTimes(1)
})
