import { beforeEach, expect, it, vi } from 'vitest'

import type { SearchState } from '@/components/base'
import { compileStringMatcher } from '@/utils/search-matcher'

import LogPage from './logs'

const page = vi.hoisted(() => ({
  states: [] as unknown[],
  cursor: 0,
  logs: [
    { type: 'info', payload: '[TCP] 192.0.2.10:50123 --> example.test:443' },
    { type: 'warning', payload: 'dial tcp 198.51.100.7:443: i/o timeout' },
    { type: 'info', payload: 'tcping example.test finished' },
  ],
}))

vi.mock('react', () => ({
  useEffect: () => {},
  useMemo: (factory: () => unknown) => factory(),
  useRef: (current: unknown) => ({ current }),
  useState: (initial: unknown) => {
    const slot = page.cursor++
    if (!(slot in page.states)) {
      page.states[slot] = typeof initial === 'function' ? initial() : initial
    }
    const set = (next: unknown) => {
      page.states[slot] =
        typeof next === 'function' ? next(page.states[slot]) : next
    }
    return [page.states[slot], set]
  },
}))
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))
vi.mock('@mui/material', () => ({ IconButton: 'button', MenuItem: 'option' }))
vi.mock('@/components/abysse/studio-icon', () => ({ StudioIcon: 'i' }))
vi.mock('@/components/base', () => ({
  BaseEmpty: 'BaseEmpty',
  BasePage: 'BasePage',
  BaseSearchBox: 'BaseSearchBox',
  BaseStyledSelect: 'select',
  VirtualList: 'VirtualList',
}))
vi.mock('@/components/log/log-item', () => ({ default: 'LogItem' }))
vi.mock('@/hooks/use-clash-log', () => ({
  useClashLog: () => [{ logFilter: 'all' }, vi.fn()],
}))
vi.mock('@/hooks/use-log-data', () => ({
  useLogData: () => ({ response: { data: page.logs } }),
}))

const find = (node: any, type: string): any => {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = find(child, type)
      if (found) return found
    }
    return undefined
  }
  if (!node?.props) return undefined
  return node.type === type ? node : find(node.props.children, type)
}

const render = () => {
  page.cursor = 0
  return LogPage()
}

// Feeds the page what BaseSearchBox emits and returns the shown log indexes.
const search = (text: string, options: Partial<SearchState>) => {
  const state = {
    text,
    matchCase: false,
    matchWholeWord: false,
    useRegularExpression: false,
    ...options,
  }
  find(render(), 'BaseSearchBox').props.onSearch(
    compileStringMatcher(text, state).matcher,
    state,
  )
  const list = find(render(), 'VirtualList')
  return Array.from({ length: list?.props.count ?? 0 }, (_, index) =>
    page.logs.indexOf(list.props.renderItem(index).props.value),
  )
}

beforeEach(() => {
  page.states = []
})

it.each<[string, Partial<SearchState>, number[]]>([
  ['TCP', { matchCase: true }, [0]],
  ['tcp', { matchCase: true }, [1, 2]],
  ['TCP', {}, [0, 1, 2]],
  ['tcp', { matchWholeWord: true }, [0, 1]],
  ['TCP', { matchWholeWord: true, matchCase: true }, [0]],
  ['dial\\s+TCP', { useRegularExpression: true }, [1]],
  ['\\[TCP\\]', { useRegularExpression: true, matchCase: true }, [0]],
])('filters logs by %j with %j', (text, options, expected) => {
  expect(search(text, options)).toEqual(expected)
})
