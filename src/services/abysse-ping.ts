import { abyssePing } from '@/services/cmds'
import {
  isInteractableMember,
  resolveMember,
  type InteractableProxyMember,
  type ProxyViewV1,
} from '@/types/proxy-view'

export type { AbyssePingResult } from '@/services/bindings'

export const ABYSSE_PING_TIMEOUT = 8000
export const ABYSSE_PING_PAUSE = 1000
export const ABYSSE_PING_COOLDOWN = 10000
export const ABYSSE_PING_URL = 'https://cp.cloudflare.com/generate_204'

export function isStandardPingUrl(url: string) {
  return [
    '',
    ABYSSE_PING_URL,
    'http://cp.cloudflare.com/generate_204',
    'https://www.gstatic.com/generate_204',
  ].includes(url.trim())
}

export function expectedPingStatus(config: Partial<IVergeConfig>) {
  return isStandardPingUrl(config.default_latency_test ?? '')
    ? 204
    : (config.abysse_ping_expected_status ?? 200)
}

export function testAbysseNode(
  proxyName: string,
  providerName: string | undefined,
  url: string,
  expectedStatus: number,
) {
  return abyssePing(proxyName, providerName ?? null, url, expectedStatus)
}

export interface PingState {
  running: boolean
  completed: number
  total: number
  cooldownUntil: number
  /** A stopped run still waits for the measurement it had started. */
  settling: boolean
}

export class AbyssePingQueue {
  private state: PingState = {
    running: false,
    completed: 0,
    total: 0,
    cooldownUntil: 0,
    settling: false,
  }
  private stopped = false
  private cooldown = ABYSSE_PING_COOLDOWN
  private listeners = new Set<() => void>()
  getSnapshot = () => this.state
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  private publish(patch: Partial<PingState>) {
    this.state = { ...this.state, ...patch }
    this.listeners.forEach((listener) => listener())
  }
  get blocked() {
    return (
      this.state.running ||
      this.state.settling ||
      Date.now() < this.state.cooldownUntil
    )
  }
  /**
   * No further task starts. The measurement already out is left to the core's deadline
   * and recorded; the wait before the next run counts from now.
   */
  stop() {
    if (!this.state.running) return
    this.stopped = true
    this.publish({
      running: false,
      settling: true,
      cooldownUntil: Date.now() + this.cooldown,
    })
  }
  /**
   * `measure` resolves to false once the remaining tasks must not run. `cooldown` is the
   * wait after the run: a single server waits as long as the pause between servers.
   */
  async run<T>(
    tasks: readonly T[],
    measure: (task: T) => Promise<boolean>,
    cooldown = ABYSSE_PING_COOLDOWN,
  ) {
    if (!tasks.length || this.blocked) return false
    // Lock synchronously, before the first asynchronous measurement.
    this.stopped = false
    this.cooldown = cooldown
    this.publish({ running: true, completed: 0, total: tasks.length })
    try {
      for (let index = 0; index < tasks.length; index += 1) {
        if (index > 0)
          await new Promise((resolve) => setTimeout(resolve, ABYSSE_PING_PAUSE))
        if (this.stopped) break
        if (!(await measure(tasks[index]))) break
        if (this.stopped) break
        this.publish({ completed: index + 1 })
      }
    } finally {
      this.publish({
        running: false,
        settling: false,
        cooldownUntil: this.stopped
          ? this.state.cooldownUntil
          : Date.now() + cooldown,
      })
      this.stopped = false
    }
    return true
  }
}

export interface PingGroup {
  group: string
  members: InteractableProxyMember[]
}
export interface PingTask {
  member: Extract<InteractableProxyMember, { kind: 'node' }>
  targets: { member: InteractableProxyMember; group: string }[]
}

const BUILTINS = new Set([
  'DIRECT',
  'REJECT',
  'REJECT-DROP',
  'PASS',
  'COMPATIBLE',
])

// A group's own servers come before its nested groups, each in the visible
// order: a server listed after a nested group is not queued behind all of it.
const nodesFirst = (members: InteractableProxyMember[]) => [
  ...members.filter((member) => member.kind === 'node'),
  ...members.filter((member) => member.kind === 'group'),
]

/** Expand nested groups without selecting them; deduplicate by the actual core/provider identity. */
export function planPing(groups: PingGroup[], view?: ProxyViewV1): PingTask[] {
  const tasks = new Map<string, PingTask>()
  const walk = (
    member: InteractableProxyMember,
    group: string,
    path: Set<string>,
    aliases: PingTask['targets'] = [],
  ) => {
    if (BUILTINS.has(member.ref.name)) return
    if (member.kind === 'group') {
      if (!view || path.has(member.group.name)) return
      const nextPath = new Set([...path, member.group.name])
      const children = member.group.members
        .map((ref) => resolveMember(view, ref))
        .filter(isInteractableMember)
      for (const child of nodesFirst(children)) {
        const selected = child.ref.name === member.group.now
        walk(
          child,
          group,
          nextPath,
          selected ? [...aliases, { member, group }] : [],
        )
      }
      return
    }
    if (
      ['direct', 'reject', 'pass', 'compatible'].includes(
        member.node.type?.toLowerCase(),
      )
    )
      return
    const source = member.node.source
    const key = JSON.stringify(
      source.kind === 'provider'
        ? [source.providerName, source.proxyName]
        : [source.proxyName],
    )
    const task = tasks.get(key) ?? { member, targets: [] }
    for (const target of [{ member, group }, ...aliases]) {
      if (
        !task.targets.some(
          (item) =>
            item.member.kind === target.member.kind &&
            item.member.ref.name === target.member.ref.name &&
            item.group === target.group,
        )
      )
        task.targets.push(target)
    }
    tasks.set(key, task)
  }
  for (const { group, members } of groups) {
    for (const member of nodesFirst(members)) walk(member, group, new Set())
  }
  return [...tasks.values()]
}
