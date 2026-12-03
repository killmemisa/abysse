import { useMemo, useRef } from 'react'

import { cachedNodeLabel } from '@/components/home/tool-format'
import { useGroupsDelays } from '@/hooks/use-group-delays'
import { useServerMarks, type ServerMarks } from '@/hooks/use-server-marks'
import { useVerge } from '@/hooks/use-verge'
import { useProxiesData } from '@/providers/app-data-context'
import type { DelaySnapshot } from '@/services/delay'
import {
  resolveMember,
  type ProxyGroupView,
  type ProxyViewV1,
  type ResolvedProxyMember,
} from '@/types/proxy-view'

import { filterSort } from './use-filter-sort'
import {
  DEFAULT_STATE,
  useHeadStateNew,
  type HeadState,
} from './use-head-state'

export interface ResolvedMemberOccurrence {
  memberIndex: number
  member: ResolvedProxyMember
}

/** One line of the groups list: a group's head, a row of its servers, or a note that it has none. */
export type GroupRow =
  | {
      kind: 'head'
      key: string
      group: ProxyGroupView
      headState: HeadState
      total: number
      open: boolean
    }
  | {
      kind: 'nodes'
      key: string
      group: ProxyGroupView
      members: ResolvedMemberOccurrence[]
      first: boolean
      last: boolean
    }
  | { kind: 'empty'; key: string; group: ProxyGroupView }

type GroupCache = {
  group: ProxyGroupView
  headState: HeadState
  columns: number
  query: string
  language: string
  latencyTimeout: number | undefined
  /// Only a list sorted by latency is rebuilt when this group's results settle.
  delays: DelaySnapshot | undefined
  marks: ServerMarks | undefined
  rows: GroupRow[]
}

const BUILTINS = new Set([
  'DIRECT',
  'REJECT',
  'REJECT-DROP',
  'PASS',
  'COMPATIBLE',
])
/** Servers among a group's choices: nested groups and DIRECT are choices, not servers. */
const serverCount = (members: ResolvedMemberOccurrence[]) =>
  members.filter(
    ({ member }) => member.kind === 'node' && !BUILTINS.has(member.ref.name),
  ).length

/** The groups a mode routes through: GLOBAL leads in the global mode. */
const modeGroups = (view: ProxyViewV1, mode: string) => {
  const groups = view.groups.filter((group) => !group.hidden)
  return mode === 'global' && view.global ? [view.global, ...groups] : groups
}

const chunk = <T>(list: T[], size: number): T[][] => {
  const rows: T[][] = []
  for (let i = 0; i < list.length; i += size) rows.push(list.slice(i, i + size))
  return rows
}

export const useRenderList = (
  mode: string,
  columns: number,
  query: string,
  language: string,
) => {
  const { proxyView } = useProxiesData()
  const { verge } = useVerge()
  const [headStates, setHeadState] = useHeadStateNew()
  const latencyTimeout = verge?.default_latency_timeout ?? undefined
  const needle = query.trim().toLocaleLowerCase()
  const marks = useServerMarks()

  const groups = useMemo(
    () => (proxyView && mode !== 'direct' ? modeGroups(proxyView, mode) : []),
    [mode, proxyView],
  )
  const groupDelays = useGroupsDelays(groups.map(({ name }) => name))
  const cacheRef = useRef<Map<string, GroupCache>>(new Map())

  const rows = useMemo<GroupRow[]>(() => {
    if (!proxyView) return []
    const cache = cacheRef.current
    return groups.flatMap((group) => {
      const headState = headStates[group.name] || DEFAULT_STATE
      const delays =
        headState.sortType === 1 ? groupDelays.get(group.name) : undefined
      const cached = cache.get(group.name)
      if (
        cached &&
        cached.group === group &&
        cached.headState === headState &&
        cached.columns === columns &&
        cached.query === needle &&
        cached.language === language &&
        cached.latencyTimeout === latencyTimeout &&
        cached.delays === delays &&
        cached.marks === marks
      )
        return cached.rows

      const all = group.members.map((member, memberIndex) => ({
        memberIndex,
        member: resolveMember(proxyView, member),
      }))
      const matching = needle
        ? all.filter(({ member }) => {
            const name = member.ref.name
            const label =
              member.kind === 'node' && member.node.source.kind !== 'provider'
                ? marks?.[name]?.label
                : undefined
            return (
              name.toLocaleLowerCase().includes(needle) ||
              cachedNodeLabel(name, language)
                .toLocaleLowerCase()
                .includes(needle) ||
              !!label?.toLocaleLowerCase().includes(needle)
            )
          })
        : all
      const sorted = filterSort(
        matching,
        group.name,
        '',
        headState.sortType,
        latencyTimeout,
      )
      // A search opens every group it finds servers in and leaves out the rest.
      const open = needle ? true : headState.open !== false
      const result: GroupRow[] =
        needle && sorted.length === 0
          ? []
          : [
              {
                kind: 'head',
                key: `head:${group.name}`,
                group,
                headState,
                total: serverCount(needle ? sorted : all),
                open,
              },
            ]
      if (result.length && open) {
        if (sorted.length === 0)
          result.push({ kind: 'empty', key: `empty:${group.name}`, group })
        else {
          const lines = chunk(sorted, columns)
          lines.forEach((members, index) =>
            result.push({
              kind: 'nodes',
              key: `nodes:${group.name}:${index}`,
              group,
              members,
              first: index === 0,
              last: index === lines.length - 1,
            }),
          )
        }
      }
      cache.set(group.name, {
        group,
        headState,
        columns,
        query: needle,
        language,
        latencyTimeout,
        delays,
        marks,
        rows: result,
      })
      return result
    })
  }, [
    columns,
    groupDelays,
    groups,
    headStates,
    language,
    latencyTimeout,
    marks,
    needle,
    proxyView,
  ])

  return { rows, groups, setHeadState }
}
