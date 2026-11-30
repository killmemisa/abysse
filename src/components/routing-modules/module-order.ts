import type {
  ModulePlacement,
  RoutingInventory,
  RoutingModule,
  RulePin,
} from '@/services/bindings'

/*
 * The «Порядок» tab: the subscription's rules in the core's order with the
 * changed modules' cards among them, as the backend places them.
 */

export type RuleOrder = Pick<
  RoutingInventory,
  'rules' | 'autoIndex' | 'placements'
>

/** A module the order shows: one that changes the route and is not switched off. */
export function isActive(row: RoutingModule) {
  return row.action.kind !== 'subscription' && row.custom?.enabled !== false
}

/**
 * Where the modules stand by their own pins, as the backend places them
 * (enhance/routing.rs): the order is drawn from these, so a pin moved in a
 * draft shows before it is saved.
 */
export function placementsOf(
  order: Pick<RuleOrder, 'rules' | 'autoIndex'>,
  modules: readonly RoutingModule[],
): ModulePlacement[] {
  return modules.filter(isActive).map((row) => {
    const { pin } = row
    if (!pin)
      return { id: row.id, before: order.autoIndex, pinned: false, lost: false }
    if (pin.kind === 'top')
      return { id: row.id, before: 0, pinned: true, lost: false }
    const rule = pin.rule.trim()
    const at = order.rules.findIndex((line) => line.trim() === rule)
    return at < 0
      ? { id: row.id, before: order.autoIndex, pinned: true, lost: true }
      : { id: row.id, before: at + 1, pinned: true, lost: false }
  })
}

export type OrderEntry =
  | { kind: 'rule'; index: number }
  /** Rules from..to (not included) shown as one line; key names the run they fold. */
  | { kind: 'fold'; from: number; to: number; key: number }
  | { kind: 'module'; placement: ModulePlacement }
  /** Where the modules without a pin stand. */
  | { kind: 'auto' }

/** A run of rules without a card longer than this folds, keeping KEEP rules at either end. */
export const FOLD_AT = 8
const KEEP = 2
/** How many folded rules one click on a fold shows. */
export const REVEAL_STEP = 200

/**
 * The tab's lines top to bottom: before each rule the cards that stand before
 * it, in the order of the modules; long runs of rules between cards fold.
 * `revealed` holds, per run (keyed by its first rule), how many folded rules
 * were opened.
 */
export function orderEntries(
  order: RuleOrder,
  modules: readonly RoutingModule[],
  revealed: ReadonlyMap<number, number> = new Map(),
): OrderEntry[] {
  const rank = new Map(modules.map((row, index) => [row.id, index]))
  const gaps = new Map<number, ModulePlacement[]>()
  for (const placement of order.placements) {
    const gap = gaps.get(placement.before)
    if (gap) gap.push(placement)
    else gaps.set(placement.before, [placement])
  }
  for (const gap of gaps.values())
    gap.sort((a, b) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0))

  const entries: OrderEntry[] = []
  let run: number[] = []
  const flush = () => {
    if (!run.length) return
    const first = run[0]
    const shown = KEEP + (revealed.get(first) ?? 0)
    if (run.length <= FOLD_AT || shown + KEEP >= run.length) {
      for (const index of run) entries.push({ kind: 'rule', index })
    } else {
      for (const index of run.slice(0, shown))
        entries.push({ kind: 'rule', index })
      entries.push({
        kind: 'fold',
        from: run[shown],
        to: run[run.length - KEEP],
        key: first,
      })
      for (const index of run.slice(-KEEP))
        entries.push({ kind: 'rule', index })
    }
    run = []
  }
  for (let index = 0; index <= order.rules.length; index++) {
    const cards = gaps.get(index) ?? []
    if (cards.length || index === order.autoIndex) {
      flush()
      if (index === order.autoIndex) entries.push({ kind: 'auto' })
      for (const placement of cards) entries.push({ kind: 'module', placement })
    }
    if (index < order.rules.length) run.push(index)
  }
  flush()
  return entries
}

/** The gap, as a rule index, that a card at `position` among the entries stands in. */
export function gapAt(
  entries: readonly OrderEntry[],
  position: number,
  rules: number,
) {
  for (let index = position + 1; index < entries.length; index++) {
    const entry = entries[index]
    if (entry.kind === 'rule') return entry.index
    if (entry.kind === 'fold') return entry.from
  }
  return rules
}

/** The pin that puts a module in the gap before rule `gap`. */
export function pinAt(order: RuleOrder, gap: number): RulePin | null {
  if (gap === order.autoIndex) return null
  if (gap === 0) return { kind: 'top' }
  return { kind: 'after', rule: order.rules[gap - 1] }
}

/**
 * The modules after a card was dropped at `to` among the entries (it was at
 * `from`): its pin follows the gap it landed in, and within that gap it keeps
 * the place among the other cards that it was dropped at.
 */
export function dropModule(
  order: RuleOrder,
  entries: readonly OrderEntry[],
  modules: readonly RoutingModule[],
  from: number,
  to: number,
): RoutingModule[] | null {
  const moved = entries[from]
  if (moved?.kind !== 'module') return null
  const next = entries.slice()
  next.splice(from, 1)
  next.splice(to, 0, moved)
  const gap = gapAt(next, to, order.rules.length)
  const id = moved.placement.id
  const pin = pinAt(order, gap)
  const rows = modules.map((row) => (row.id === id ? { ...row, pin } : row))
  // Its neighbours in the same gap decide where it goes among the modules.
  const after = next.slice(to + 1).find((entry) => entry.kind !== 'auto')
  const before = next
    .slice(0, to)
    .reverse()
    .find((entry) => entry.kind !== 'auto')
  const anchor =
    after?.kind === 'module'
      ? { id: after.placement.id, place: 0 }
      : before?.kind === 'module'
        ? { id: before.placement.id, place: 1 }
        : null
  if (!anchor) return rows
  const self = rows.findIndex((row) => row.id === id)
  const [row] = rows.splice(self, 1)
  const target = rows.findIndex((item) => item.id === anchor.id)
  rows.splice(target + anchor.place, 0, row)
  return rows
}

/** A rule line in its parts; commas inside the brackets of a logical rule stay in. */
export function ruleParts(rule: string) {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let index = 0; index < rule.length; index++) {
    const char = rule[index]
    if (char === '(') depth++
    else if (char === ')') depth--
    else if (char === ',' && depth === 0) {
      parts.push(rule.slice(start, index).trim())
      start = index + 1
    }
  }
  parts.push(rule.slice(start).trim())
  const options: string[] = []
  while (
    parts.length > 2 &&
    /^(no-resolve|src)$/i.test(parts[parts.length - 1])
  )
    options.unshift(parts.pop()!)
  const type = parts[0] ?? ''
  const policy = parts.length > 1 ? parts[parts.length - 1] : ''
  const value = parts.slice(1, -1).join(',')
  return { type, value, policy, options }
}

/** The kinds of rule in a folded run, most frequent first, at most three. */
export function foldSummary(
  rules: readonly string[],
  from: number,
  to: number,
) {
  const counts = new Map<string, number>()
  for (let index = from; index < to; index++) {
    const type = ruleParts(rules[index]).type
    counts.set(type, (counts.get(type) ?? 0) + 1)
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([type, count]) => ({ type, count }))
}
