import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { answerDeepLinkImport, getPendingDeepLinkImport } from '@/services/cmds'
import { readDeepLinkImport } from '@/services/deep-link-import'

import { DeepLinkImportDialog } from './deep-link-import-dialog'

const state = vi.hoisted(() => ({ armed: null as unknown }))

vi.mock('react', () => ({
  useSyncExternalStore: (_subscribe: unknown, getSnapshot: () => unknown) =>
    getSnapshot(),
  useState: (initial: unknown) => [
    state.armed ?? initial,
    (next: unknown) => {
      state.armed = next
    },
  ],
  useEffect: (effect: () => void) => {
    effect()
  },
}))
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))
vi.mock('@mui/material', () => ({ Alert: 'div', Typography: 'p' }))
vi.mock('@/components/base', () => ({ BaseDialog: 'dialog' }))
vi.mock('@/services/cmds', () => ({
  answerDeepLinkImport: vi.fn().mockResolvedValue(null),
  getPendingDeepLinkImport: vi.fn().mockResolvedValue(null),
}))
vi.mock('@/services/notice-service', () => ({
  showNotice: { error: vi.fn() },
}))
vi.mock('@/services/query-client', () => ({ revalidateQueries: vi.fn() }))

const request = {
  id: 7,
  url: 'https://sub.example.invalid/subscription?token=***',
  name: 'Work',
}

const flush = () => vi.advanceTimersByTimeAsync(0)

const text = (node: unknown): string => {
  if (typeof node === 'string') return node
  if (Array.isArray(node)) return node.map(text).join('\n')
  if (typeof node === 'object' && node !== null && 'props' in node) {
    return text((node.props as { children?: unknown }).children)
  }
  return ''
}

const showRequest = async () => {
  vi.mocked(getPendingDeepLinkImport).mockResolvedValueOnce(request)
  readDeepLinkImport()
  await flush()
  const dialog = DeepLinkImportDialog()
  if (!dialog) throw new Error('the pending import is not shown')
  return dialog
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  state.armed = null
})

afterEach(() => {
  vi.useRealTimers()
})

it('shows what would be imported and imports only after confirmation', async () => {
  const dialog = await showRequest()

  expect(text(dialog.props.children)).toContain(request.url)
  expect(text(dialog.props.children)).toContain(request.name)
  expect(answerDeepLinkImport).not.toHaveBeenCalled()

  // A click already on its way when the request appears does not import it.
  expect(dialog.props.okDisabled).toBe(true)
  dialog.props.onOk()
  await flush()
  expect(answerDeepLinkImport).not.toHaveBeenCalled()

  await vi.advanceTimersByTimeAsync(1000)
  const armed = DeepLinkImportDialog()
  expect(armed?.props.okDisabled).toBe(false)
  armed?.props.onOk()
  await flush()
  expect(answerDeepLinkImport).toHaveBeenCalledExactlyOnceWith(request.id, true)
  expect(DeepLinkImportDialog()).toBeNull()
})

it.each(['onCancel', 'onClose'] as const)(
  'declines the import on %s',
  async (handler) => {
    const dialog = await showRequest()

    dialog.props[handler]()
    await flush()
    expect(answerDeepLinkImport).toHaveBeenCalledExactlyOnceWith(
      request.id,
      false,
    )
    expect(DeepLinkImportDialog()).toBeNull()
  },
)
