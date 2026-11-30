import { describe, expect, it } from 'vitest'

import type { ProxyGroupView, ProxyViewV1 } from '@/types/proxy-view'

import {
  currentServerName,
  planServerSelection,
  serverGroups,
  visibleServerMembers,
} from './server-model'

const group = (
  name: string,
  members: ProxyGroupView['members'],
  now?: string,
  type = 'Selector',
): ProxyGroupView => ({
  name,
  members,
  now,
  type,
  history: [],
  udp: true,
  xudp: false,
  tfo: false,
  mptcp: false,
  smux: false,
})
const node = (name: string) => ({ kind: 'node' as const, name, recordId: name })
const ref = (name: string) => ({ kind: 'group' as const, name })
const fastest = group(
  'Fastest group',
  [node('France | mieru'), node('Germany')],
  'Germany',
  'URLTest',
)
const root = group(
  'Subscription',
  [ref(fastest.name), node('Latvia'), node('DIRECT')],
  'Latvia',
)
const unrelated = group('Video rules', [node('Japan')], 'Japan')
const view: ProxyViewV1 = {
  schemaVersion: 1,
  orderSource: 'runtime',
  providerState: 'ready',
  global: group('GLOBAL', [ref(root.name)], root.name),
  direct: 'DIRECT',
  groups: [root, fastest, unrelated],
  records: {},
  standalone: [],
  providers: [],
}

describe('home subscription selection', () => {
  it('includes reachable subscription groups without unrelated rule selectors', () => {
    expect(serverGroups(view, 'rule').map((g) => g.name)).toEqual([
      'Subscription',
      'Fastest group',
    ])
  })
  it('selects the leaf before switching the root, preserving unrelated rules', () => {
    expect(planServerSelection(view, root, fastest, 'France | mieru')).toEqual(
      [
        { group: 'Fastest group', member: 'France | mieru' },
        { group: 'Subscription', member: 'Fastest group' },
      ],
    )
    expect(planServerSelection(view, root, unrelated, 'Japan')).toEqual([])
  })
  it('includes GLOBAL in the route when global mode is selected', () => {
    expect(serverGroups(view, 'global').map((g) => g.name)).toEqual([
      'GLOBAL',
      'Subscription',
      'Fastest group',
    ])
    expect(
      planServerSelection(view, view.global!, fastest, 'Germany').at(-1),
    ).toEqual({ group: 'GLOBAL', member: 'Subscription' })
  })
  it('keeps literal node names and removes built-in actions', () => {
    expect(visibleServerMembers(root).map((member) => member.name)).toEqual([
      'Fastest group',
      'Latvia',
    ])
    expect(visibleServerMembers(fastest)[0].name).toBe('France | mieru')
  })
  it('rejects missing or unresolved nodes and terminates cycles', () => {
    const cyclic = group(
      'Loop',
      [ref('Loop'), { kind: 'unresolved', name: 'Missing', reason: 'missing' }],
      'Loop',
    )
    const cyclicView = { ...view, groups: [cyclic] }
    expect(planServerSelection(cyclicView, cyclic, cyclic, 'Missing')).toEqual(
      [],
    )
    expect(planServerSelection(cyclicView, cyclic, fastest, 'Germany')).toEqual(
      [],
    )
    expect(currentServerName(cyclicView, cyclic)).toBe('Loop')
    expect(serverGroups(cyclicView, 'rule')).toHaveLength(1)
  })
})
