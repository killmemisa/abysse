import { expect, it } from 'vitest'

import { liveRoutes, type ExitCountry } from './live-routes'

const declared: Record<string, string> = {
  'LV Riga-1': 'LV',
  'LV Riga-2': 'LV',
  'DE Frankfurt-1': 'DE',
}
const countryOf = (node: string): ExitCountry | null =>
  declared[node] ? { code: declared[node], source: 'declared' } : null
const via = (...chains: string[]) => ({ chains })

it('draws one route per exit country of the nodes that carry traffic', () => {
  const result = liveRoutes(
    [
      via('LV Riga-1', 'Auto', 'Abysse'),
      via('LV Riga-2', 'Abysse'),
      via('DE Frankfurt-1', 'YouTube'),
      via('DIRECT'),
      via('Unnamed node', 'Abysse'),
      via(),
    ],
    countryOf,
  )
  expect(result).toEqual({
    routes: [
      { code: 'DE', source: 'declared', count: 1 },
      { code: 'LV', source: 'declared', count: 2 },
    ],
    unknown: 1,
  })
})

it('shows nothing for a module that carries no traffic', () => {
  expect(liveRoutes([via('LV Riga-1', 'Abysse')], countryOf).routes).toEqual([
    { code: 'LV', source: 'declared', count: 1 },
  ])
  expect(liveRoutes([], countryOf)).toEqual({ routes: [], unknown: 0 })
})

it('prefers a measured country over the declared one', () => {
  const measured = (node: string): ExitCountry | null =>
    node === 'LV Riga-2' ? { code: 'LV', source: 'measured' } : countryOf(node)
  expect(
    liveRoutes([via('LV Riga-1'), via('LV Riga-2')], measured).routes,
  ).toEqual([{ code: 'LV', source: 'measured', count: 2 }])
})
