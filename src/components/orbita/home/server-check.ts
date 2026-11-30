import { useEffect, useRef, useState } from 'react'

import type { ServerCheck } from '@/services/bindings'
import { checkServer, networkLost } from '@/services/cmds'
import {
  resolveMember,
  type ProxyGroupView,
  type ProxyNodeView,
  type ProxyViewV1,
} from '@/types/proxy-view'

/** The node that carries the main group's traffic, as the core reports the selection. */
export type ServerTarget = {
  node: string
  provider: string | null
  /** Mihomo names the rule's target, usually this group, in its dial errors. */
  group: string
  url: string
}

export type ServerStatus =
  | { state: 'checking' }
  | { state: 'reachable'; delay: number }
  | {
      state: 'unreachable'
      failure: 'offline' | 'timeout' | 'rejected' | 'failed'
    }

const RECHECK_MS = 60_000
const RETRY_MS = 15_000
const CONFIRM_MS = 2_000
/** The controller restarts with the core right after the tunnel comes up. */
const CORE_RETRY_MS = 1_500
/** Asking the core whether the computer still has a network sends the server nothing. */
const NETWORK_WATCH_MS = 2_000
const NOT_SERVERS = new Set([
  'direct',
  'reject',
  'rejectdrop',
  'pass',
  'compatible',
  'dns',
])

const isServer = (node: ProxyNodeView) =>
  !NOT_SERVERS.has(node.type.toLowerCase().replace(/[-_]/g, ''))

export function serverTarget(
  view: ProxyViewV1 | null | undefined,
  root: ProxyGroupView | undefined,
  url: string,
): ServerTarget | null {
  if (!view || !root) return null
  let group = root
  const visited = new Set<string>()
  while (group.now && !visited.has(group.name)) {
    visited.add(group.name)
    const ref = group.members.find((member) => member.name === group.now)
    if (!ref) return null
    const member = resolveMember(view, ref)
    if (member.kind === 'group') {
      group = member.group
      continue
    }
    if (member.kind !== 'node' || !isServer(member.node)) return null
    const source = member.node.source
    return source.kind === 'provider'
      ? {
          node: source.proxyName,
          provider: source.providerName,
          group: root.name,
          url,
        }
      : { node: member.ref.name, provider: null, group: root.name, url }
  }
  return null
}

// What the home screen last learned, so coming back to it shows that while it asks again.
let last: { key: string; status: ServerStatus } | null = null

/**
 * Asks the core whether `target` carries traffic while `active`, and keeps asking. While
 * `watched`, a lost network is noticed within seconds instead of at the next check.
 */
export function useServerCheck(
  target: ServerTarget | null,
  active: boolean,
  watched: boolean,
): ServerStatus {
  const key = active && target ? JSON.stringify(target) : ''
  const [shown, setShown] = useState<{ key: string; status: ServerStatus }>({
    key: '',
    status: { state: 'checking' },
  })
  const watchedRef = useRef(watched)
  useEffect(() => {
    watchedRef.current = watched
  }, [watched])
  useEffect(() => {
    if (!key) return
    const { node, provider, group, url } = JSON.parse(key) as ServerTarget
    let status: ServerStatus =
      last?.key === key ? last.status : { state: 'checking' }
    let failures = 0
    let disposed = false
    let timer = 0
    // The newest check; the answer of an older one no longer counts.
    let turn = 0
    const later = (ms: number) => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => void run(), ms)
    }
    const publish = (next: ServerStatus) => {
      status = next
      last = { key, status: next }
      setShown({ key, status: next })
    }
    const run = async () => {
      window.clearTimeout(timer)
      const mine = ++turn
      let outcome: ServerCheck
      try {
        outcome = await checkServer(node, provider, group, url)
      } catch {
        // No answer from the core is no answer about the server.
        if (!disposed && mine === turn) later(CORE_RETRY_MS)
        return
      }
      if (disposed || mine !== turn) return
      if (outcome.status === 'reachable') {
        failures = 0
        publish({ state: 'reachable', delay: outcome.delay })
        later(RECHECK_MS)
        return
      }
      failures += 1
      // A working connection is not called broken on one failed request, nor a fresh one on
      // one quick failure. A fresh timeout is shown at once: the user has waited it out.
      const confirm =
        status.state === 'reachable' || outcome.status !== 'timeout'
      if (confirm && failures < 2) {
        later(CONFIRM_MS)
        return
      }
      publish({
        state: 'unreachable',
        failure:
          outcome.status !== 'failed'
            ? outcome.status
            : outcome.rejected
              ? 'rejected'
              : 'failed',
      })
      later(RETRY_MS)
    }
    void run()
    let watchTimer = 0
    let losses = 0
    const watch = async () => {
      let lost: boolean | null = null
      if (watchedRef.current) lost = await networkLost().catch(() => null)
      if (disposed) return
      watchTimer = window.setTimeout(() => void watch(), NETWORK_WATCH_MS)
      // One sighting may fall between the loss of a network and the next one coming up.
      losses = lost ? losses + 1 : 0
      const offline =
        status.state === 'unreachable' && status.failure === 'offline'
      if (losses >= 2 && !offline) {
        turn += 1
        publish({ state: 'unreachable', failure: 'offline' })
        later(RETRY_MS)
      } else if (lost === false && offline) {
        failures = 0
        publish({ state: 'checking' })
        void run()
      }
    }
    watchTimer = window.setTimeout(() => void watch(), NETWORK_WATCH_MS)
    return () => {
      disposed = true
      window.clearTimeout(timer)
      window.clearTimeout(watchTimer)
    }
  }, [key])
  if (shown.key === key) return shown.status
  return last?.key === key ? last.status : { state: 'checking' }
}
