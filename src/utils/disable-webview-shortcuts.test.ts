import { afterEach, expect, it, vi } from 'vitest'

import { disableWebViewShortcuts } from './disable-webview-shortcuts'

afterEach(() => vi.unstubAllGlobals())

it('suppresses the browser F6 action without consuming unrelated key events', () => {
  const document = new EventTarget()
  vi.stubGlobal('document', document)
  const cleanup = disableWebViewShortcuts()
  const key = (name: string) => {
    const event = new Event('keydown', { cancelable: true })
    Object.defineProperty(event, 'key', { value: name })
    document.dispatchEvent(event)
    return event
  }

  expect(key('F6').defaultPrevented).toBe(true)
  expect(key('a').defaultPrevented).toBe(false)
  cleanup()
  expect(key('F6').defaultPrevented).toBe(false)
})
