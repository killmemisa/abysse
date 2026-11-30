import { expect, it } from 'vitest'

import type { RoutingModule } from '@/services/routing-modules'

import { changedModuleIds, reconcileModules } from './modules-reconcile'

const builtin = (id: string): RoutingModule => ({
  id,
  action: { kind: 'subscription' },
  custom: null,
  pin: null,
})
const custom = (id: string): RoutingModule => ({
  ...builtin(id),
  custom: {
    name: id,
    enabled: true,
    domains: ['one.example', 'two.example'],
    domainSuffixes: [],
    processes: [],
  },
})
const a = builtin('a'),
  b = builtin('b'),
  c = builtin('c'),
  d = builtin('d')
const one = custom('one'),
  two = custom('two'),
  three = custom('three')

function permutations(rows: RoutingModule[]): RoutingModule[][] {
  if (!rows.length) return [[]]
  return rows.flatMap((row) =>
    permutations(rows.filter((other) => other.id !== row.id)).map((rest) => [
      row,
      ...rest,
    ]),
  )
}

it('replays every permutation of five rows over unchanged priority and remote field edits', () => {
  const base = [a, b, c, d, one]
  const edited: RoutingModule = { ...b, action: { kind: 'block' } }
  const remote = [a, edited, c, d, one]
  for (const local of permutations(base)) {
    expect(reconcileModules(base, local, base)).toEqual(local)
    expect(reconcileModules(base, local, remote)).toEqual(
      local.map((row) => (row === b ? edited : row)),
    )
  }
})

it('honours every explicitly reversed pair when both windows change the order', () => {
  const base = [a, b, c, d, one]
  const orders = permutations(base)
  for (const local of orders) {
    for (const remote of orders) {
      const merged = reconcileModules(base, local, remote).map((row) => row.id)
      for (const [index, first] of base.entries()) {
        for (const second of base.slice(index + 1)) {
          if (
            local.indexOf(second) < local.indexOf(first) ||
            remote.indexOf(second) < remote.indexOf(first)
          ) {
            if (merged.indexOf(second.id) > merged.indexOf(first.id)) {
              throw new Error(
                `Lost priority of ${second.id} over ${first.id}: ${merged.join(',')}`,
              )
            }
          }
        }
      }
    }
  }
})

it('marks additions, removals, edits and changes in relative priority', () => {
  expect(changedModuleIds([a, one, b], [a, two, b])).toEqual(
    new Set(['one', 'two']),
  )
  expect(
    changedModuleIds([a, b, c], [b, a, { ...c, action: { kind: 'direct' } }]),
  ).toEqual(new Set(['b', 'a', 'c']))
  expect(changedModuleIds([one], [structuredClone(one)])).toEqual(new Set())
})

it('preserves remote priority and deletion when the draft only edits a route', () => {
  const base = [a, b, one]
  const local = [a, { ...b, action: { kind: 'direct' } } as RoutingModule, one]
  const remote = [b, two, a]
  expect(reconcileModules(base, local, remote)).toEqual([local[1], two, a])
  expect(remote).toEqual([b, two, a])
  expect(local).toHaveLength(3)
})

it('overlays two independent priority changes and places new modules next to their local anchor', () => {
  const base = [a, b, c, d]
  expect(reconcileModules(base, [b, a, one, c, d], [two, a, b, d, c])).toEqual([
    two,
    b,
    a,
    d,
    one,
    c,
  ])
  expect(
    reconcileModules(base, [b, a, c, d, one, three], [a, b, c, d]),
  ).toEqual([b, a, c, d, one, three])
})

it('keeps independent remote swaps inside the range of a longer local move', () => {
  expect(reconcileModules([a, b, c, d], [d, a, b, c], [a, c, b, d])).toEqual([
    d,
    a,
    c,
    b,
  ])
})

it('retains edits to distinct rule fields and merges alternative conditions', () => {
  const base = one.custom!
  const local: RoutingModule = {
    ...one,
    custom: {
      ...base,
      name: 'Local name',
      domains: ['two.example', 'local.example'],
    },
  }
  const remote: RoutingModule = {
    ...one,
    action: { kind: 'block' },
    custom: {
      ...base,
      name: 'Remote name',
      enabled: false,
      domains: [...base.domains, 'remote.example'],
      processes: ['app.exe'],
    },
  }
  expect(reconcileModules([one], [local], [remote])).toEqual([
    {
      ...remote,
      custom: {
        ...remote.custom,
        name: 'Local name',
        domains: ['two.example', 'remote.example', 'local.example'],
      },
    },
  ])
})

it('honours confirmed local deletion and can restore an explicitly edited, remotely deleted card', () => {
  const edited: RoutingModule = { ...one, action: { kind: 'block' } }
  expect(reconcileModules([one, two], [edited], [two, three])).toEqual([
    three,
    edited,
  ])
  expect(reconcileModules([one, two], [one], [two, three])).toEqual([three])
})

it('resolves conflicting removals to a valid set of local conditions', () => {
  const local = { ...one, custom: { ...one.custom!, domains: ['one.example'] } }
  const remote = {
    ...one,
    custom: { ...one.custom!, domains: ['two.example'] },
  }
  expect(reconcileModules([one], [local], [remote])).toEqual([local])
})
