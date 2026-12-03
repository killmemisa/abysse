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
  ABYSSE_PING_COOLDOWN,
  ABYSSE_PING_PAUSE,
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

/** The standard (non-Abysse) checks a person started, counted together. */
export interface StandardRun {
  running: boolean
  completed: number
  total: number
  /** Stopped: no new measurement starts; those already out are still counted. */
  stopping: boolean
}
const IDLE_RUN: StandardRun = {
  running: false,
  completed: 0,
  total: 0,
  stopping: false,
}

export class DelayManager {
  readonly ping = new AbyssePingQueue()
  private config: Partial<IVergeConfig> = {}
  private view?: ProxyViewV1
  private standardJobs = 0
  changingPolicy = false
  get hasActiveChecks() {
    const ping = this.ping.getSnapshot()
    return this.standardJobs > 0 || ping.running || ping.settling
  }

  private run = IDLE_RUN
  private runs = 0
  // Raised by stop(): a batch started before it takes no further server.
  private generation = 0
  private runListeners = new Set<() => void>()
  getRun = () => this.run
  /** Tells of changes to the standard run and to the groups being checked. */
  subscribeRun = (listener: () => void) => {
    this.runListeners.add(listener)
    return () => {
      this.runListeners.delete(listener)
    }
  }
  private publishRun(next: StandardRun) {
    this.run = next
    this.runListeners.forEach((listener) => listener())
  }

  // The groups whose batch is out, in either mode: every screen shows the same, and a second
  // batch of a group does not start.
  private testing = new Map<string, number>()
  private testingSnapshot: ReadonlySet<string> = new Set()
  getTestingGroups = () => this.testingSnapshot
  private markTesting(groups: readonly string[], change: 1 | -1) {
    for (const group of groups) {
      const count = (this.testing.get(group) ?? 0) + change
      if (count > 0) this.testing.set(group, count)
      else this.testing.delete(group)
    }
    this.testingSnapshot = new Set(this.testing.keys())
    this.runListeners.forEach((listener) => listener())
  }
  private anyTesting(groups: readonly string[]) {
    return groups.some((group) => this.testing.has(group))
  }
  private beginRun(total: number) {
    this.runs += 1
    this.publishRun(
      this.run.running
        ? { ...this.run, total: this.run.total + total }
        : { running: true, completed: 0, total, stopping: false },
    )
  }
  private stepRun() {
    if (this.run.running)
      this.publishRun({ ...this.run, completed: this.run.completed + 1 })
  }
  private endRun() {
    this.runs -= 1
    if (this.runs === 0) this.publishRun(IDLE_RUN)
  }

  /**
   * Stops the checks in progress, wherever they were started: no further server is
   * measured, and the measurements already out finish and are recorded.
   */
  stop() {
    this.ping.stop()
    if (this.runs > 0 && !this.run.stopping) {
      this.generation += 1
      this.publishRun({ ...this.run, stopping: true })
    }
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
  /** An Abysse Ping run, or the last measurement of a stopped one, is out. */
  private get pingBusy() {
    const ping = this.ping.getSnapshot()
    return ping.running || ping.settling
  }
  get abysseEnabled() {
    return this.config.abysse_ping === true
  }
  get canStartPing() {
    return !this.changingPolicy && !this.ping.blocked && this.standardJobs === 0
  }
  /** A stopped standard run is still out: no standard check starts until it is in. */
  private get standardBlocked() {
    return this.changingPolicy || this.pingBusy || this.run.stopping
  }

  /**
   * Marks servers as untested for a run, remembering what each showed: a run stopped before
   * a server puts that back (restore). One entry per server, the latest marker.
   */
  private markRun(
    targets: Iterable<{ member: InteractableProxyMember; group: string }>,
    delay: number,
  ) {
    const marked = new Map<
      string,
      {
        member: InteractableProxyMember
        group: string
        previous: DelayUpdate | undefined
        marker: DelayUpdate
      }
    >()
    for (const { member, group } of targets) {
      const key = hashKey(member, group)
      const previous = marked.has(key)
        ? marked.get(key)!.previous
        : this.cache.get(key)
      marked.set(key, {
        member,
        group,
        previous,
        marker: this.setDelay(member, group, delay),
      })
      this.queueGroupNotification(group)
    }
    return marked
  }

  /**
   * What a server showed before a run that never reached it, with its own time. A result
   * another check wrote meanwhile stays, and a wait marker is never put back.
   */
  private restore(
    member: InteractableProxyMember,
    group: string,
    previous: DelayUpdate | undefined,
    marker: DelayUpdate,
  ) {
    const key = hashKey(member, group)
    if (this.cache.get(key) !== marker) return
    if (previous && previous.delay !== -2) this.cache.set(key, previous)
    else this.cache.delete(key)
    this.queueItemUpdate(
      key,
      this.cache.get(key) ?? {
        delay: this.getDelayFix(member, group),
        updatedAt: 0,
      },
    )
    this.queueGroupNotification(group)
  }

  async checkGroupsDelay(groups: PingGroup[], timeout: number) {
    if (this.abysseEnabled) return this.checkAbyssePing(groups)
    const names = groups.map(({ group }) => group)
    if (this.standardBlocked || this.anyTesting(names)) return false
    const marked = this.markRun(
      groups.flatMap(({ group, members }) =>
        members.map((member) => ({ member, group })),
      ),
      -1,
    )
    const previous = new Map(
      [...marked].map(([key, { previous }]) => [key, previous]),
    )
    const cache = this.cache
    const generation = this.generation
    this.markTesting(names, 1)
    this.beginRun(groups.reduce((sum, { members }) => sum + members.length, 0))
    try {
      for (const { members, group } of groups) {
        if (cache !== this.cache || generation !== this.generation) break
        await this.checkListDelay(members, group, timeout, 36, false, previous)
      }
    } finally {
      // The groups a stop never reached.
      if (cache === this.cache)
        for (const { member, group, previous, marker } of marked.values())
          this.restore(member, group, previous, marker)
      this.endRun()
      this.markTesting(names, -1)
    }
    return true
  }

  private async checkAbyssePing(
    groups: PingGroup[],
    cooldown = ABYSSE_PING_COOLDOWN,
  ) {
    const names = groups.map(({ group }) => group)
    if (!this.canStartPing || this.anyTesting(names)) return false
    const tasks = planPing(groups, this.view)
    // Keep explicit untested entries so core history cannot restore stale values.
    const marked = this.markRun(
      tasks.flatMap(({ targets }) => targets),
      -1,
    )
    const url = this.config.default_latency_test?.trim() || ABYSSE_PING_URL
    const expectedStatus = expectedPingStatus(this.config)
    const cache = this.cache
    this.markTesting(names, 1)
    try {
      return await this.runAbysse(tasks, cache, url, expectedStatus, cooldown)
    } finally {
      if (cache === this.cache)
        for (const { member, group, previous, marker } of marked.values())
          this.restore(member, group, previous, marker)
      this.markTesting(names, -1)
    }
  }

  private runAbysse(
    tasks: ReturnType<typeof planPing>,
    cache: Map<string, DelayUpdate>,
    url: string,
    expectedStatus: number,
    cooldown: number,
  ) {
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
    }, cooldown)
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
    this.queueItemUpdate(key, update)
    return update
  }

  private queueItemUpdate(key: string, update: DelayUpdate) {
    const queue = this.pendingItemUpdates.get(key)
    if (queue) {
      queue.push(update)
    } else {
      this.pendingItemUpdates.set(key, [update])
    }
    this.scheduleItemFlush()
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

  /**
   * A single test may notify immediately; a batch defers notification until it settles.
   * A single server waits only the pause between servers before the next check, so several
   * can be checked in a row. `counted` shows the check as a run a person can stop.
   */
  async checkDelay(
    member: InteractableProxyMember,
    group: string,
    timeout: number,
    counted = false,
  ): Promise<DelayUpdate> {
    if (this.abysseEnabled) {
      await this.checkAbyssePing(
        [{ group, members: [member] }],
        member.kind === 'node' ? ABYSSE_PING_PAUSE : ABYSSE_PING_COOLDOWN,
      )
      return (
        this.getDelayUpdate(member, group) ?? {
          delay: this.getDelayFix(member, group),
          updatedAt: 0,
        }
      )
    }
    if (this.standardBlocked)
      return { delay: this.getDelayFix(member, group), updatedAt: 0 }
    this.standardJobs += 1
    if (counted) this.beginRun(1)
    try {
      const update = await this.measureDelay(member, group, timeout, this.cache)
      if (counted) this.stepRun()
      this.queueGroupNotification(group)
      return update ?? { delay: this.getDelayFix(member, group), updatedAt: 0 }
    } finally {
      this.standardJobs -= 1
      if (counted) this.endRun()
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

  /**
   * `previous`: this batch is part of a run of several groups, which counts its servers and
   * knows what each showed before the run.
   */
  async checkListDelay(
    proxies: InteractableProxyMember[],
    group: string,
    timeout: number,
    concurrency = 36,
    automatic = false,
    previous?: ReadonlyMap<string, DelayUpdate | undefined>,
  ) {
    if (this.abysseEnabled) {
      if (automatic) return
      await this.checkAbyssePing([{ group, members: proxies }])
      return
    }
    const counted = !!previous
    if (this.standardBlocked || (!counted && this.testing.has(group))) return
    this.standardJobs += 1
    if (!counted) {
      this.beginRun(proxies.length)
      this.markTesting([group], 1)
    }
    debugLog(
      `[DelayManager] 批量测试延迟开始，组: ${group}, 数量: ${proxies.length}, 并发数: ${concurrency}`,
    )
    const cache = this.cache
    const generation = this.generation
    this.activeBatches.set(group, (this.activeBatches.get(group) ?? 0) + 1)
    // What a stopped batch puts back for the servers it never measured.
    const marked = this.markRun(
      proxies.map((member) => ({ member, group })),
      -2,
    )

    let index = 0
    const startTime = Date.now()

    const help = async (): Promise<void> => {
      const position = index++
      const currMember = proxies[position]
      if (!currMember || cache !== this.cache) return
      if (generation !== this.generation) return
      const currName = currMember.ref.name

      try {
        // Until its measurement starts, the server keeps the run's own marker: a stop
        // during the stagger below puts back what it showed (restore).
        // Stagger requests so a batch does not hit the core at once.
        if (index > 1) {
          await new Promise((resolve) =>
            setTimeout(resolve, Math.random() * 200),
          )
        }
        if (generation !== this.generation) return

        // Do not reorder a list around the pointer while batch results are arriving.
        await this.measureDelay(currMember, group, timeout, cache)
      } catch (error) {
        console.error(
          `[DelayManager] 批量测试单个代理出错，代理: ${currName}`,
          error,
        )
        this.record(cache, currMember, group, 1e6)
      }
      this.stepRun()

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
      if (cache === this.cache)
        for (const [key, entry] of marked)
          this.restore(
            entry.member,
            group,
            previous ? previous.get(key) : entry.previous,
            entry.marker,
          )
      this.standardJobs -= 1
      if (!counted) {
        this.endRun()
        this.markTesting([group], -1)
      }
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
