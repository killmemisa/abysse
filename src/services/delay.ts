import {
  delayProxyByName,
  healthcheckNodeInProvider,
  type ProxyDelay,
} from 'tauri-plugin-mihomo-api'

import {
  memberDetails,
  providerNameOf,
  type InteractableProxyMember,
  type ResolvedProxyMember,
} from '@/types/proxy-view'
import type { ProxyViewV1 } from '@/types/proxy-view'
import { debugLog } from '@/utils/debug'
import { DELAY_CHECK_FAILED } from '@/utils/delay'
import { isValidUrl } from '@/utils/network'

import {
  AbyssePingQueue,
  ABYSSE_PING_TIMEOUT,
  ABYSSE_PING_URL,
  expectedPingStatus,
  testAbysseNode,
  planPing,
  type PingGroup,
} from './abysse-ping'
import { reportFrontendError } from './frontend-diagnostics'

export type DelaySnapshot = {
  of: (member: ResolvedProxyMember) => number
}

// Providers and protocols reuse names, so a name alone does not identify a server.
const hashKey = (member: ResolvedProxyMember, group: string) =>
  JSON.stringify([
    group,
    member.kind,
    member.kind === 'node' ? providerNameOf(member.node) : undefined,
    member.ref.name,
    memberDetails(member)?.type,
  ])

export interface DelayUpdate {
  delay: number
  elapsed?: number
  updatedAt: number
}

const CACHE_TTL = 30 * 60 * 1000

export class DelayManager {
  readonly ping = new AbyssePingQueue()
  private config: Partial<IVergeConfig> = {}
  private view?: ProxyViewV1
  private standardJobs = 0
  changingPolicy = false
  get hasActiveChecks() {
    return this.standardJobs > 0 || this.ping.getSnapshot().running
  }
  configure(config: Partial<IVergeConfig>) {
    const next = { ...this.config, ...config }
    const changed =
      !!next.abysse_ping !== !!this.config.abysse_ping ||
      (next.abysse_ping &&
        (next.default_latency_test !== this.config.default_latency_test ||
          expectedPingStatus(next) !== expectedPingStatus(this.config)))
    this.config = next
    if (changed) {
      for (const key of this.cache.keys())
        this.pendingItemUpdates.set(key, [{ delay: -1, updatedAt: 0 }])
      for (const cache of this.caches.values()) cache.clear()
      this.groupSnapshots.clear()
      this.groupSetSnapshots.clear()
      for (const group of this.groupListenerMap.keys())
        this.queueGroupNotification(group)
      this.scheduleItemFlush()
    }
  }
  setProxyView(view: ProxyViewV1) {
    this.view = view
  }
  /** Scopes results to the profile (uid) whose servers are being shown and tested. */
  setProfile(profile: string | null | undefined) {
    const next = profile ?? ''
    if (next === this.profile) return
    // Checks still running belong to the previous profile and will never settle.
    for (const [key, { delay }] of this.cache)
      if (delay < 0) this.cache.delete(key)
    this.profile = next
    this.cache = this.caches.get(next) ?? new Map()
    this.caches.set(next, this.cache)
    this.pendingItemUpdates = new Map()
    for (const key of this.listenerMap.keys())
      this.pendingItemUpdates.set(key, [
        this.cache.get(key) ?? { delay: -1, updatedAt: 0 },
      ])
    this.groupSnapshots.clear()
    this.groupSetSnapshots.clear()
    // Not a batch result: a group must not wait for a batch that was just abandoned.
    for (const group of this.groupListenerMap.keys())
      this.pendingGroupUpdates.add(group)
    this.scheduleGroupFlush()
    this.scheduleItemFlush()
  }
  get abysseEnabled() {
    return this.config.abysse_ping === true
  }
  get canStartPing() {
    return !this.changingPolicy && !this.ping.blocked && this.standardJobs === 0
  }

  async checkGroupsDelay(groups: PingGroup[], timeout: number) {
    if (this.abysseEnabled) return this.checkAbyssePing(groups)
    if (this.changingPolicy || this.ping.getSnapshot().running) return false
    for (const { members, group } of groups) {
      for (const member of members) this.setDelay(member, group, -1)
      this.queueGroupNotification(group)
    }
    const cache = this.cache
    for (const { members, group } of groups) {
      if (cache !== this.cache) break
      await this.checkListDelay(members, group, timeout)
    }
    return true
  }

  private async checkAbyssePing(groups: PingGroup[]) {
    if (!this.canStartPing) return false
    const tasks = planPing(groups, this.view)
    // Keep explicit untested entries so core history cannot restore stale values.
    for (const { targets } of tasks) {
      for (const { member, group } of targets) {
        this.setDelay(member, group, -1)
        this.queueGroupNotification(group)
      }
    }
    const url = this.config.default_latency_test?.trim() || ABYSSE_PING_URL
    const expectedStatus = expectedPingStatus(this.config)
    const cache = this.cache
    return this.ping.run(tasks, async ({ member, targets }) => {
      targets.forEach((target) => {
        this.record(cache, target.member, target.group, -2)
        this.queueGroupNotification(target.group)
      })
      // Await the core's context deadline, not a JS race that could release the queue
      // while the native request is still running. Mihomo cancels the HTTP test at 8s.
      const update = await this.measureDelay(
        member,
        targets[0].group,
        ABYSSE_PING_TIMEOUT,
        cache,
        { url, expectedStatus },
      )
      if (!update) return false
      targets.forEach((target) => {
        this.record(cache, target.member, target.group, update.delay, {
          elapsed: update.elapsed,
        })
        this.queueGroupNotification(target.group)
      })
      return true
    })
  }
  private profile = ''
  private cache = new Map<string, DelayUpdate>()
  // Profiles may share every group and server name, so each keeps its own results.
  private caches = new Map([[this.profile, this.cache]])
  private urlMap = new Map<string, string>()

  private listenerMap = new Map<string, (update: DelayUpdate) => void>()

  private groupListenerMap = new Map<string, Set<() => void>>()
  // Consumers compare snapshot identity; replace it only when the group settles.
  private groupSnapshots = new Map<string, DelaySnapshot>()
  private groupSetSnapshots = new Map<
    string,
    ReadonlyMap<string, DelaySnapshot>
  >()
  // Suppress sort notifications until every measurement in a group batch settles.
  private activeBatches = new Map<string, number>()

  private pendingItemUpdates = new Map<string, DelayUpdate[]>()
  private pendingGroupUpdates = new Set<string>()
  private itemFlushScheduled = false
  private groupFlushScheduled = false

  private scheduleOnNextFrame(run: () => void): void {
    if (typeof window !== 'undefined') {
      if (typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(run)
        return
      }
      if (typeof window.setTimeout === 'function') {
        window.setTimeout(run, 0)
        return
      }
    }

    Promise.resolve().then(run)
  }

  private scheduleItemFlush() {
    if (this.itemFlushScheduled) return
    this.itemFlushScheduled = true

    this.scheduleOnNextFrame(() => {
      this.itemFlushScheduled = false
      const updates = this.pendingItemUpdates
      this.pendingItemUpdates = new Map()

      updates.forEach((queue, key) => {
        const listener = this.listenerMap.get(key)
        if (!listener) return

        queue.forEach((update) => {
          try {
            listener(update)
          } catch (error) {
            console.error(
              `[DelayManager] 通知节点延迟监听器失败: ${key}`,
              error,
            )
          }
        })
      })
    })
  }

  private scheduleGroupFlush() {
    if (this.groupFlushScheduled) return
    this.groupFlushScheduled = true

    this.scheduleOnNextFrame(() => {
      this.groupFlushScheduled = false
      const groups = this.pendingGroupUpdates
      this.pendingGroupUpdates = new Set()

      groups.forEach((group) => {
        const listeners = this.groupListenerMap.get(group)
        if (!listeners) return
        // Copied before iterating: a listener is free to unsubscribe as it runs.
        for (const listener of [...listeners]) {
          try {
            listener()
          } catch (error) {
            console.error(
              `[DelayManager] 通知分组延迟监听器失败: ${group}`,
              error,
            )
          }
        }
      })
    })
  }

  private queueGroupNotification(group: string) {
    if ((this.activeBatches.get(group) ?? 0) > 0) return
    // Invalidate the set wrapper while retaining unaffected per-group identities.
    this.groupSnapshots.delete(group)
    this.groupSetSnapshots.clear()
    this.pendingGroupUpdates.add(group)
    this.scheduleGroupFlush()
  }

  /** Cached set snapshot for `useSyncExternalStore` identity comparisons. */
  groupsDelays(groupKey: string): ReadonlyMap<string, DelaySnapshot> {
    const cached = this.groupSetSnapshots.get(groupKey)
    if (cached) return cached

    const names = groupKey ? groupKey.split(' ') : []
    const snapshots = new Map(
      names.map((name) => [name, this.groupDelays(name)]),
    )
    this.groupSetSnapshots.set(groupKey, snapshots)
    return snapshots
  }

  /** Cached group snapshot whose identity changes only when that group settles. */
  groupDelays(group: string): DelaySnapshot {
    const existing = this.groupSnapshots.get(group)
    if (existing) return existing

    const snapshot: DelaySnapshot = {
      of: (member) => this.getDelayFix(member, group),
    }
    this.groupSnapshots.set(group, snapshot)
    return snapshot
  }

  setUrl(group: string, url: string) {
    if (!isValidUrl(url)) {
      debugLog(`[DelayManager] 拒绝无效测试URL，组: ${group}, URL: ${url}`)
      this.urlMap.delete(group)
      return
    }
    debugLog(`[DelayManager] 设置测试URL，组: ${group}, URL: ${url}`)
    this.urlMap.set(group, url)
  }

  getUrl(group: string) {
    const url = this.urlMap.get(group)
    debugLog(
      `[DelayManager] 获取测试URL，组: ${group}, URL: ${url || '未设置'}`,
    )
    return url || 'http://cp.cloudflare.com/generate_204'
  }

  setListener(
    member: ResolvedProxyMember,
    group: string,
    listener: (update: DelayUpdate) => void,
  ) {
    const key = hashKey(member, group)
    this.listenerMap.set(key, listener)
  }

  removeListener(member: ResolvedProxyMember, group: string) {
    const key = hashKey(member, group)
    this.listenerMap.delete(key)
  }

  /** Multiple views may subscribe independently; notifications occur only after settle. */
  addGroupListener(group: string, listener: () => void): () => void {
    const listeners = this.groupListenerMap.get(group) ?? new Set()
    listeners.add(listener)
    this.groupListenerMap.set(group, listeners)

    return () => {
      const current = this.groupListenerMap.get(group)
      if (!current) return
      current.delete(listener)
      if (current.size === 0) this.groupListenerMap.delete(group)
    }
  }

  setDelay(
    member: ResolvedProxyMember,
    group: string,
    delay: number,
    meta?: { elapsed?: number },
  ): DelayUpdate {
    const key = hashKey(member, group)
    debugLog(
      `[DelayManager] 设置延迟，代理: ${member.ref.name}, 组: ${group}, 延迟: ${delay}`,
    )
    const update: DelayUpdate = {
      delay,
      elapsed: meta?.elapsed,
      updatedAt: Date.now(),
    }

    this.cache.set(key, update)

    const queue = this.pendingItemUpdates.get(key)
    if (queue) {
      queue.push(update)
    } else {
      this.pendingItemUpdates.set(key, [update])
    }
    this.scheduleItemFlush()

    return update
  }

  // A reply that outlived its profile may describe a same-named server of the next one.
  private record(
    cache: Map<string, DelayUpdate>,
    ...result: Parameters<DelayManager['setDelay']>
  ) {
    return cache === this.cache ? this.setDelay(...result) : undefined
  }

  getDelayUpdate(member: ResolvedProxyMember, group: string) {
    const key = hashKey(member, group)
    const entry = this.cache.get(key)
    if (!entry) return undefined

    if (!this.abysseEnabled && Date.now() - entry.updatedAt > CACHE_TTL) {
      this.cache.delete(key)
      return undefined
    }

    return { ...entry }
  }

  getDelay(member: ResolvedProxyMember, group: string) {
    const update = this.getDelayUpdate(member, group)
    return update ? update.delay : -1
  }

  getDelayFix(member: ResolvedProxyMember, group: string) {
    if (member.kind === 'unresolved') return -1
    const details = memberDetails(member)
    const update = this.getDelayUpdate(member, group)
    if (update) return update.delay
    // Core history includes numeric delays from failed expected-status checks.
    // Only this session's validated results may be shown in Abysse Ping mode.
    if (this.abysseEnabled) return -1

    if (details?.history && details.history.length > 0) {
      return details.history[details.history.length - 1].delay || 1e6
    }
    return -1
  }

  async unifiedDelayCheck(
    name: string,
    url: string,
    timeout: number,
    providerName?: string,
  ) {
    if (providerName)
      return healthcheckNodeInProvider(providerName, name, url, timeout)
    return delayProxyByName(name, url, timeout)
  }

  /** A single test may notify immediately; a batch defers notification until it settles. */
  async checkDelay(
    member: InteractableProxyMember,
    group: string,
    timeout: number,
  ): Promise<DelayUpdate> {
    if (this.abysseEnabled) {
      await this.checkAbyssePing([{ group, members: [member] }])
      return (
        this.getDelayUpdate(member, group) ?? {
          delay: this.getDelayFix(member, group),
          updatedAt: 0,
        }
      )
    }
    if (this.changingPolicy || this.ping.getSnapshot().running)
      return { delay: this.getDelayFix(member, group), updatedAt: 0 }
    this.standardJobs += 1
    try {
      const update = await this.measureDelay(member, group, timeout, this.cache)
      this.queueGroupNotification(group)
      return update ?? { delay: this.getDelayFix(member, group), updatedAt: 0 }
    } finally {
      this.standardJobs -= 1
    }
  }

  /** Resolves to nothing when `cache` stopped being the active profile's results. */
  private async measureDelay(
    member: InteractableProxyMember,
    group: string,
    timeout: number,
    cache: Map<string, DelayUpdate>,
    abysseTest?: { url: string; expectedStatus: number },
  ): Promise<DelayUpdate | undefined> {
    const name = member.ref.name
    const providerName =
      member.kind === 'node' ? providerNameOf(member.node) : undefined
    const apiName =
      member.kind === 'node' && member.node.source.kind === 'provider'
        ? member.node.source.proxyName
        : name
    debugLog(
      `[DelayManager] 开始测试延迟，代理: ${name}, 组: ${group}, 超时: ${timeout}ms`,
    )

    if (!this.record(cache, member, group, -2)) return undefined

    const startTime = Date.now()
    let timeoutId: ReturnType<typeof setTimeout> | undefined
    const url = abysseTest?.url || this.getUrl(group)
    const diagnosticContext = `URL test: type=${memberDetails(member)?.type || 'unknown'}, provider=${!!providerName}, timeout=${timeout}ms, target=${url}`

    try {
      debugLog(`[DelayManager] 调用API测试延迟，代理: ${name}, URL: ${url}`)

      const timeoutPromise = abysseTest
        ? undefined
        : new Promise<ProxyDelay>((resolve) => {
            timeoutId = setTimeout(() => resolve({ delay: 0 }), timeout)
          })

      const request = abysseTest
        ? testAbysseNode(
            apiName,
            providerName,
            url,
            abysseTest.expectedStatus,
          ).then(
            (result): ProxyDelay => ({
              delay:
                result.status === 'passed'
                  ? result.delay
                  : result.status === 'timeout'
                    ? 0
                    : DELAY_CHECK_FAILED,
            }),
          )
        : this.unifiedDelayCheck(apiName, url, timeout, providerName)
      const result = await (timeoutPromise
        ? Promise.race([request, timeoutPromise])
        : request)
      clearTimeout(timeoutId)
      if (result.delay === 0) {
        reportFrontendError(
          'latency',
          'URL test timed out or returned no measurement',
          diagnosticContext,
        )
      }

      const elapsedTime = Date.now() - startTime
      if (!abysseTest && elapsedTime < 500) {
        await new Promise((resolve) => setTimeout(resolve, 500 - elapsedTime))
      }

      const delay = result.delay
      const elapsed = elapsedTime
      debugLog(`[DelayManager] 延迟测试完成，代理: ${name}, 结果: ${delay}ms`)

      return this.record(cache, member, group, delay, { elapsed })
    } catch (error) {
      reportFrontendError('latency', error, diagnosticContext)
      if (!abysseTest) await new Promise((resolve) => setTimeout(resolve, 500))
      console.error(`[DelayManager] 延迟测试出错，代理: ${name}`, error)
      const delay = 1e6 // error
      const elapsed = Date.now() - startTime

      return this.record(cache, member, group, delay, { elapsed })
    } finally {
      clearTimeout(timeoutId)
    }
  }

  async checkListDelay(
    proxies: InteractableProxyMember[],
    group: string,
    timeout: number,
    concurrency = 36,
    automatic = false,
  ) {
    if (this.abysseEnabled) {
      if (automatic) return
      await this.checkAbyssePing([{ group, members: proxies }])
      return
    }
    if (this.changingPolicy || this.ping.getSnapshot().running) return
    this.standardJobs += 1
    debugLog(
      `[DelayManager] 批量测试延迟开始，组: ${group}, 数量: ${proxies.length}, 并发数: ${concurrency}`,
    )
    const cache = this.cache
    this.activeBatches.set(group, (this.activeBatches.get(group) ?? 0) + 1)
    proxies.forEach((member) => {
      this.setDelay(member, group, -2)
    })

    let index = 0
    const startTime = Date.now()

    const help = async (): Promise<void> => {
      const currMember = proxies[index++]
      if (!currMember || cache !== this.cache) return
      const currName = currMember.ref.name

      try {
        this.setDelay(currMember, group, -2)

        // Stagger requests so a batch does not hit the core at once.
        if (index > 1) {
          await new Promise((resolve) =>
            setTimeout(resolve, Math.random() * 200),
          )
        }

        // Do not reorder a list around the pointer while batch results are arriving.
        await this.measureDelay(currMember, group, timeout, cache)
      } catch (error) {
        console.error(
          `[DelayManager] 批量测试单个代理出错，代理: ${currName}`,
          error,
        )
        this.record(cache, currMember, group, 1e6)
      }

      return help()
    }

    const actualConcurrency = Math.min(concurrency, proxies.length, 10)
    debugLog(`[DelayManager] 实际并发数: ${actualConcurrency}`)

    const promiseList: Promise<void>[] = []
    for (let i = 0; i < actualConcurrency; i++) {
      promiseList.push(help())
    }

    try {
      await Promise.all(promiseList)
    } finally {
      this.standardJobs -= 1
      // Always release the batch and notify; otherwise failures leave stale sort state.
      const remaining = (this.activeBatches.get(group) ?? 1) - 1
      if (remaining > 0) {
        this.activeBatches.set(group, remaining)
      } else {
        this.activeBatches.delete(group)
        this.queueGroupNotification(group)
      }
    }
    const totalTime = Date.now() - startTime
    debugLog(
      `[DelayManager] 批量测试延迟完成，组: ${group}, 总耗时: ${totalTime}ms`,
    )
  }
}

export default new DelayManager()
