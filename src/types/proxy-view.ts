import type {
  ProxyViewV1_Serialize as ProxyViewV1,
  ProxyGroupView_Serialize as ProxyGroupView,
  ProxyNodeView_Serialize as ProxyNodeView,
  ProxyMemberRef,
} from '@/services/bindings'
export type {
  ProxyViewV1_Serialize as ProxyViewV1,
  ProxyGroupView_Serialize as ProxyGroupView,
  ProxyNodeView_Serialize as ProxyNodeView,
  ProxyMemberRef,
} from '@/services/bindings'

export type ResolvedProxyMember =
  | {
      kind: 'group'
      ref: Extract<ProxyMemberRef, { kind: 'group' }>
      group: ProxyGroupView
    }
  | {
      kind: 'node'
      ref: Extract<ProxyMemberRef, { kind: 'node' }>
      node: ProxyNodeView
    }
  | {
      kind: 'unresolved'
      ref: Extract<ProxyMemberRef, { kind: 'unresolved' }>
    }

export type InteractableProxyMember = Exclude<
  ResolvedProxyMember,
  { kind: 'unresolved' }
>

export type ProxyMemberOccurrenceBinding =
  | { kind: 'group'; name: string; occurrence: number }
  | {
      kind: 'node'
      name: string
      source: ProxyNodeView['source']
      occurrence: number
    }

export interface InteractableProxyMemberOccurrence {
  memberIndex: number
  member: InteractableProxyMember
}

export const getRecord = (view: ProxyViewV1, recordId: string) =>
  view.records[recordId]

const findGroup = (view: ProxyViewV1, name: string) =>
  view.global?.name === name
    ? view.global
    : view.groups.find((group) => group.name === name)

export function resolveMember(
  view: ProxyViewV1,
  member: ProxyMemberRef,
): ResolvedProxyMember {
  if (member.kind === 'unresolved') {
    return { kind: 'unresolved', ref: member }
  }
  if (member.kind === 'group') {
    const group = findGroup(view, member.name)
    if (!group) throw new Error('Proxy view group not found: ' + member.name)
    return { kind: 'group', ref: member, group }
  }

  const node = getRecord(view, member.recordId)
  if (!node) {
    throw new Error('Proxy view record not found: ' + member.recordId)
  }
  return { kind: 'node', ref: member, node }
}

export const isInteractableMember = (
  member: ResolvedProxyMember,
): member is InteractableProxyMember => member.kind !== 'unresolved'

export const memberDetails = (member: ResolvedProxyMember) =>
  member.kind === 'node'
    ? member.node
    : member.kind === 'group'
      ? member.group
      : undefined

export const providerNameOf = (node: ProxyNodeView) =>
  node.source.kind === 'provider' ? node.source.providerName : undefined

const sameSource = (
  left: ProxyNodeView['source'],
  right: ProxyNodeView['source'],
) =>
  left.kind === right.kind &&
  left.proxyName === right.proxyName &&
  (left.kind === 'core' ||
    (right.kind === 'provider' && left.providerName === right.providerName))

const matchesMemberBinding = (
  member: ResolvedProxyMember,
  binding: ProxyMemberOccurrenceBinding,
) =>
  member.kind === binding.kind &&
  member.ref.name === binding.name &&
  (member.kind !== 'node' ||
    (binding.kind === 'node' && sameSource(member.node.source, binding.source)))

export function toMemberOccurrenceBinding(
  members: readonly ResolvedProxyMember[],
  memberIndex: number,
): ProxyMemberOccurrenceBinding | undefined {
  const member = members[memberIndex]
  if (!member || !isInteractableMember(member)) return undefined

  const binding: ProxyMemberOccurrenceBinding =
    member.kind === 'node'
      ? {
          kind: 'node',
          name: member.ref.name,
          source: member.node.source,
          occurrence: 0,
        }
      : { kind: 'group', name: member.ref.name, occurrence: 0 }

  for (let index = 0; index < memberIndex; index += 1) {
    if (matchesMemberBinding(members[index], binding)) {
      binding.occurrence += 1
    }
  }

  return binding
}

export function rebindMemberOccurrence(
  members: readonly ResolvedProxyMember[],
  binding: ProxyMemberOccurrenceBinding,
): InteractableProxyMemberOccurrence | undefined {
  let occurrence = 0

  for (const [memberIndex, member] of members.entries()) {
    if (
      !isInteractableMember(member) ||
      !matchesMemberBinding(member, binding)
    ) {
      continue
    }
    if (occurrence === binding.occurrence) return { memberIndex, member }
    occurrence += 1
  }

  return undefined
}
