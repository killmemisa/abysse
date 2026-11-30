import { describe, expect, it } from 'vitest'

import {
  dropModule,
  orderEntries,
  pinAt,
  placementsOf,
  ruleParts,
  type RuleOrder,
} from './module-order'

const rules = [
  'DOMAIN,lan.local,DIRECT',
  'DOMAIN-SUFFIX,a.com,Proxy',
  'DOMAIN-SUFFIX,b.com,Proxy',
  'MATCH,Proxy',
]
const order: RuleOrder = {
  rules,
  autoIndex: 1,
  placements: [
    { id: 'telegram', before: 1, pinned: false, lost: false },
    { id: 'claude', before: 1, pinned: false, lost: false },
    { id: 'steam', before: 3, pinned: true, lost: false },
  ],
}
const modules = [
  {
    id: 'claude',
    action: { kind: 'direct' as const },
    custom: null,
    pin: null,
  },
  {
    id: 'telegram',
    action: { kind: 'block' as const },
    custom: null,
    pin: null,
  },
  {
    id: 'steam',
    action: { kind: 'direct' as const },
    custom: null,
    pin: { kind: 'after' as const, rule: rules[2] },
  },
]

describe('module order', () => {
  it('puts the cards before their rule in the order of the modules', () => {
    const entries = orderEntries(order, modules)
    expect(
      entries.map((entry) =>
        entry.kind === 'rule'
          ? entry.index
          : entry.kind === 'module'
            ? entry.placement.id
            : entry.kind,
      ),
    ).toEqual([0, 'auto', 'claude', 'telegram', 1, 2, 'steam', 3])
  })

  it('folds a long run of rules between cards', () => {
    const long: RuleOrder = {
      rules: Array.from({ length: 30 }, (_, i) => `DOMAIN,${i}.com,Proxy`),
      autoIndex: 0,
      placements: [],
    }
    const entries = orderEntries(long, [])
    const fold = entries.find((entry) => entry.kind === 'fold')
    expect(fold).toEqual({ kind: 'fold', from: 2, to: 28, key: 0 })
    expect(orderEntries(long, [], new Map([[0, 200]]))).toHaveLength(31)
  })

  it('pins by the gap a card lands in', () => {
    expect(pinAt(order, 1)).toBeNull()
    expect(pinAt(order, 0)).toEqual({ kind: 'top' })
    expect(pinAt(order, 3)).toEqual({ kind: 'after', rule: rules[2] })
  })

  it('drops a card after a rule and keeps its place among the cards there', () => {
    const entries = orderEntries(order, modules)
    // claude (2) dropped right before steam (6 once claude has left): after rule 2.
    const next = dropModule(order, entries, modules, 2, 5)
    expect(next?.map((row) => [row.id, row.pin ?? null])).toEqual([
      ['telegram', null],
      ['claude', { kind: 'after', rule: rules[2] }],
      ['steam', { kind: 'after', rule: rules[2] }],
    ])
  })

  it('places a draft by its own pins, a lost anchor back at the usual place', () => {
    const draft = [
      ...modules,
      {
        id: 'own',
        action: { kind: 'direct' as const },
        custom: {
          name: 'Own',
          enabled: true,
          domains: [],
          domainSuffixes: [],
          processes: [],
        },
        pin: { kind: 'after' as const, rule: 'DOMAIN,gone.com,Proxy' },
      },
      {
        id: 'off',
        action: { kind: 'direct' as const },
        custom: {
          name: 'Off',
          enabled: false,
          domains: [],
          domainSuffixes: [],
          processes: [],
        },
        pin: null,
      },
    ]
    expect(placementsOf(order, draft)).toEqual([
      { id: 'claude', before: 1, pinned: false, lost: false },
      { id: 'telegram', before: 1, pinned: false, lost: false },
      { id: 'steam', before: 3, pinned: true, lost: false },
      { id: 'own', before: 1, pinned: true, lost: true },
    ])
  })

  it('reads a logical rule whole', () => {
    expect(ruleParts('OR,((RuleSet,doh),(RuleSet,cdn)),Proxy')).toEqual({
      type: 'OR',
      value: '((RuleSet,doh),(RuleSet,cdn))',
      policy: 'Proxy',
      options: [],
    })
    expect(ruleParts('IP-CIDR,1.2.3.0/24,DIRECT,no-resolve').options).toEqual([
      'no-resolve',
    ])
  })
})
