/** Where the country of an exit node is known from. */
export type ExitSource = 'declared' | 'measured'
export type ExitCountry = { code: string; source: ExitSource }
export type LiveRoute = ExitCountry & {
  /** Active connections leaving through nodes of this country. */
  count: number
}

// Outbounds of the core itself: no exit node carries this traffic.
const BUILT_IN = new Set([
  'DIRECT',
  'REJECT',
  'REJECT-DROP',
  'PASS',
  'COMPATIBLE',
  'DNS',
])

/**
 * Groups the active connections by the country of the node that carries them.
 * The core lists a connection's chain from that node up to the top group, so
 * the node is the one actually used, also inside an automatic group. A country
 * is only what is known for the node; a node without one is counted apart.
 */
export function liveRoutes(
  connections: readonly { chains: readonly string[] }[],
  countryOf: (node: string) => ExitCountry | null,
) {
  const byCountry = new Map<string, LiveRoute>()
  let unknown = 0
  for (const { chains } of connections) {
    const node = chains[0]
    if (!node || BUILT_IN.has(node)) continue
    const country = countryOf(node)
    if (!country) {
      unknown += 1
      continue
    }
    const route = byCountry.get(country.code)
    if (!route) byCountry.set(country.code, { ...country, count: 1 })
    else {
      route.count += 1
      // One measured node is enough to say the country was observed.
      if (country.source === 'measured') route.source = 'measured'
    }
  }
  return {
    routes: [...byCountry.values()].sort((a, b) =>
      a.code.localeCompare(b.code),
    ),
    unknown,
  }
}
