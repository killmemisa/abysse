import type {
  ProxyGroupView,
  ProxyViewV1,
  ResolvedProxyMember,
} from '@/types/proxy-view'

export function serverProtocol(
  member: ResolvedProxyMember,
): string | undefined {
  if (member.kind !== 'node' || !member.node.type) return undefined
  const type = member.node.type
  const names: Record<string, string> = {
    ss: 'Shadowsocks',
    shadowsocks: 'Shadowsocks',
    shadowsocksr: 'ShadowsocksR',
    vmess: 'VMess',
    vless: 'VLESS',
    trojan: 'Trojan',
    mieru: 'Mieru',
    hysteria: 'Hysteria',
    hysteria2: 'Hysteria 2',
    tuic: 'TUIC',
    wireguard: 'WireGuard',
    socks5: 'SOCKS5',
    http: 'HTTP',
    ssh: 'SSH',
    anytls: 'AnyTLS',
  }
  return [
    names[type.toLowerCase()] ?? type,
    member.node.transport,
    member.node.security,
  ]
    .filter(Boolean)
    .join(' · ')
}

const selectableTypes = new Set(['selector', 'urltest', 'fallback'])
const builtins = new Set([
  'DIRECT',
  'REJECT',
  'REJECT-DROP',
  'PASS',
  'COMPATIBLE',
])

export function serverGroups(
  view: ProxyViewV1,
  mode: string,
): ProxyGroupView[] {
  const candidates = view.groups.filter(
    (group) => !group.hidden && selectableTypes.has(group.type.toLowerCase()),
  )
  const root = mode === 'global' ? view.global : primaryServerGroup(candidates)
  if (!root) return []
  const result: ProxyGroupView[] = []
  const visited = new Set<string>()
  const collect = (group: ProxyGroupView) => {
    if (visited.has(group.name)) return
    visited.add(group.name)
    result.push(group)
    for (const member of group.members) {
      if (member.kind !== 'group') continue
      const child = candidates.find(
        (candidate) => candidate.name === member.name,
      )
      if (child) collect(child)
    }
  }
  collect(root)
  return result
}

export function primaryServerGroup(
  groups: ProxyGroupView[],
): ProxyGroupView | undefined {
  const nested = new Set(
    groups.flatMap((g) =>
      g.members.filter((m) => m.kind === 'group').map((m) => m.name),
    ),
  )
  return (
    groups.find(
      (g) => g.type.toLowerCase() === 'selector' && !nested.has(g.name),
    ) ??
    groups.find((g) => g.type.toLowerCase() === 'selector') ??
    groups[0]
  )
}

export function currentServerName(
  view: ProxyViewV1,
  group?: ProxyGroupView,
): string {
  const visited = new Set<string>()
  let current = group
  while (current?.now && !visited.has(current.name)) {
    visited.add(current.name)
    const next = view.groups.find((g) => g.name === current?.now)
    if (!next) return current.now
    current = next
  }
  return group?.now || ''
}

export function visibleServerMembers(group: ProxyGroupView) {
  return group.members.filter((member) => !builtins.has(member.name))
}

export interface ServerSelection {
  group: string
  member: string
}

/** Select the leaf first, then route its parents to it without changing unrelated groups. */
export function planServerSelection(
  view: ProxyViewV1,
  root: ProxyGroupView,
  target: ProxyGroupView,
  member: string,
): ServerSelection[] {
  if (!target.members.some((m) => m.name === member && m.kind !== 'unresolved'))
    return []
  const visited = new Set<string>()
  const find = (group: ProxyGroupView): ServerSelection[] | undefined => {
    if (group.name === target.name) return [{ group: target.name, member }]
    if (visited.has(group.name)) return undefined
    visited.add(group.name)
    for (const ref of group.members) {
      if (ref.kind !== 'group') continue
      const child = view.groups.find((g) => g.name === ref.name)
      if (!child) continue
      const path = find(child)
      if (path) return [...path, { group: group.name, member: child.name }]
    }
    return undefined
  }
  return find(root) ?? []
}
