import { isEqual } from 'lodash-es'

import type { CustomModule, RoutingModule } from '@/services/routing-modules'

const byId = (rows: RoutingModule[]) =>
  new Map(rows.map((row) => [row.id, row]))

export function changedModuleIds(base: RoutingModule[], next: RoutingModule[]) {
  const before = byId(base)
  const after = byId(next)
  const changed = new Set<string>()
  const kept = base.filter((row) => after.has(row.id))
  let index = 0
  for (const row of next) {
    if (!isEqual(before.get(row.id), row)) changed.add(row.id)
    if (before.has(row.id) && kept[index++].id !== row.id) changed.add(row.id)
  }
  for (const row of base) {
    if (!after.has(row.id)) changed.add(row.id)
  }
  return changed
}

function mergeConditions(base: string[], local: string[], remote: string[]) {
  if (isEqual(local, base)) return remote
  if (isEqual(remote, base)) return local
  const original = new Set(base)
  const draft = new Set(local)
  return [
    ...new Set([
      ...remote.filter((value) => !original.has(value) || draft.has(value)),
      ...local.filter((value) => !original.has(value)),
    ]),
  ]
}

function mergeCustom(
  base: CustomModule,
  local: CustomModule,
  remote: CustomModule,
) {
  const merged = {
    name: local.name === base.name ? remote.name : local.name,
    enabled: local.enabled === base.enabled ? remote.enabled : local.enabled,
    domains: mergeConditions(base.domains, local.domains, remote.domains),
    domainSuffixes: mergeConditions(
      base.domainSuffixes,
      local.domainSuffixes,
      remote.domainSuffixes,
    ),
    processes: mergeConditions(
      base.processes,
      local.processes,
      remote.processes,
    ),
  }
  // Independent removals can otherwise leave a rule with no match conditions.
  if (
    !merged.domains.length &&
    !merged.domainSuffixes.length &&
    !merged.processes.length
  ) {
    return {
      ...merged,
      domains: local.domains,
      domainSuffixes: local.domainSuffixes,
      processes: local.processes,
    }
  }
  return merged
}

function mergePriority(
  shared: RoutingModule[],
  base: Map<string, number>,
  local: Map<string, number>,
  remote: Map<string, number>,
) {
  // Every new priority points from a later base row to an earlier one, so
  // their union is acyclic even when both windows reordered the same cards.
  const precedes = (first: string, second: string) =>
    base.get(first)! > base.get(second)! &&
    (local.get(first)! < local.get(second)! ||
      remote.get(first)! < remote.get(second)!)
  const blockers = shared.map(
    (row) => shared.filter((before) => precedes(before.id, row.id)).length,
  )
  return shared.map(() => {
    // Pick the first eligible row in remote order to keep unaffected ties stable.
    const index = blockers.indexOf(0)
    const next = shared[index]
    blockers[index] = -1
    shared.forEach((row, i) => {
      if (precedes(next.id, row.id)) blockers[i]--
    })
    return next
  })
}

function applyLocalOrder(
  base: RoutingModule[],
  local: RoutingModule[],
  remote: RoutingModule[],
) {
  const remoteIds = byId(remote)
  const baseRank = new Map(base.map((row, i) => [row.id, i]))
  const localRank = new Map(local.map((row, i) => [row.id, i]))
  const shared = remote.filter(
    (row) => baseRank.has(row.id) && localRank.has(row.id),
  )
  const remoteRank = new Map(shared.map((row, i) => [row.id, i]))
  const localShared = local.filter((row) => remoteRank.has(row.id))
  const hasPriorityChanges = (rows: RoutingModule[]) =>
    rows.some(
      (row, i) =>
        i > 0 && baseRank.get(rows[i - 1].id)! > baseRank.get(row.id)!,
    )
  let ordered = shared
  if (hasPriorityChanges(localShared)) {
    ordered = hasPriorityChanges(shared)
      ? mergePriority(shared, baseRank, localRank, remoteRank)
      : localShared.map((row) => remoteIds.get(row.id)!)
  }
  const replacements = new Map(shared.map((row, i) => [row.id, ordered[i]]))

  const before = new Map<string, RoutingModule[]>()
  let additions: RoutingModule[] = []
  for (const row of local) {
    if (!remoteIds.has(row.id)) additions.push(row)
    else if (additions.length) {
      before.set(row.id, additions)
      additions = []
    }
  }
  return remote
    .flatMap((row) => {
      const item = replacements.get(row.id) ?? row
      return [...(before.get(item.id) ?? []), item]
    })
    .concat(additions)
}

export function reconcileModules(
  base: RoutingModule[],
  local: RoutingModule[],
  remote: RoutingModule[],
): RoutingModule[] {
  const before = byId(base)
  const draft = byId(local)
  const incoming = byId(remote)
  const remoteRows = remote.flatMap((row) => {
    const current = draft.get(row.id)
    const original = before.get(row.id)
    if (!current) return original ? [] : [row]
    if (!original) return [current]
    if (isEqual(current, original)) return [row]
    return [
      {
        ...row,
        action: isEqual(current.action, original.action)
          ? row.action
          : current.action,
        custom:
          original.custom && current.custom && row.custom
            ? mergeCustom(original.custom, current.custom, row.custom)
            : row.custom,
      },
    ]
  })
  // A remote deletion stands unless this draft explicitly edited that row.
  const remaining = local.filter(
    (row) => incoming.has(row.id) || !isEqual(row, before.get(row.id)),
  )
  return applyLocalOrder(base, remaining, remoteRows)
}
