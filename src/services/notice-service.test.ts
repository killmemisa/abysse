import { afterEach, expect, test } from 'vitest'

import {
  getSnapshotNotices,
  hideNotice,
  showNotice,
  subscriptionErrorKey,
} from './notice-service'

afterEach(() => {
  getSnapshotNotices().forEach((notice) => hideNotice(notice.id))
})

test('subscription format failures stay readable in direct and wrapped notices', () => {
  const failure = {
    code: 'SUBSCRIPTION_FORMAT_INVALID',
    detail: 'secret-subscription-body',
  }
  const key = 'profiles.page.feedback.errors.invalidFormat'
  expect(subscriptionErrorKey(failure)).toBe(key)
  showNotice.error(failure)
  expect(getSnapshotNotices()[0].i18n).toEqual({ key })
  showNotice.error('profiles.page.feedback.errors.updateFailed', failure)
  expect(getSnapshotNotices()).toHaveLength(1)
  expect(getSnapshotNotices()[0].i18n).toEqual({ key })
  expect(JSON.stringify(getSnapshotNotices()[0].i18n)).not.toContain('secret')
})

test('a declined administrator prompt is shown by its own text alone', () => {
  showNotice.error('layout.components.serviceMigration.errors.actionFailed', {
    code: 'SERVICE_ELEVATION_DECLINED',
    detail: 'the administrator prompt was declined',
  })
  expect(getSnapshotNotices()[0].i18n).toEqual({
    key: 'settings.feedback.errors.clashService.elevationDeclined',
  })
})

test('a service removal held by the kill switch is shown by its own text alone', () => {
  showNotice.error({
    code: 'SERVICE_KILL_SWITCH_HELD',
    detail: 'Release Kill switch before uninstalling the service',
  })
  expect(getSnapshotNotices()[0].i18n).toEqual({
    key: 'settings.feedback.errors.clashService.killSwitchHeld',
  })
})

test('HWID failures retain their explanation while network errors remain retryable', () => {
  expect(
    subscriptionErrorKey({ code: 'SUBSCRIPTION_HWID_LIMIT', detail: 'limit' }),
  ).toBe('profiles.page.feedback.errors.hwidLimit')
  expect(
    subscriptionErrorKey({ code: 'PROFILE_IMPORT_FAILED', detail: 'timeout' }),
  ).toBeUndefined()
})
