import type { ProxyViewV1 } from '@/types/proxy-view'
import { resolveMember, isInteractableMember } from '@/types/proxy-view'

import { claimStartupPing, getProfiles, getProxyView } from './cmds'
import delayManager from './delay'
import { reportFrontendError } from './frontend-diagnostics'

/** One native-process startup check and one check per newly activated import. */
export class SubscriptionPing {
  private added = new Set<string>()
  private seen = new Set<string>()
  private ready = new Set<string>()
  private checking = false
  private timer?: ReturnType<typeof setTimeout>
  private attempts = new Map<string, number>()
  private startupRequested = false
  private startupUid?: string
  private coreIsReady = false
  private generation = 0

  constructor(
    private readProfiles: () => Promise<IProfilesConfig>,
    private readView: () => Promise<ProxyViewV1>,
    private claimStartup: () => Promise<boolean> = async () => false,
  ) {}

  async startup(enabled: boolean) {
    if (this.startupRequested) return
    this.startupRequested = true
    const generation = this.generation
    try {
      // Consume the receipt even when disabled: enabling later is not a launch.
      if (!(await this.claimStartup()) || !enabled) return
      const uid = (await this.readProfiles()).current
      if (
        !uid ||
        this.seen.has(uid) ||
        !delayManager.abysseEnabled ||
        generation !== this.generation
      )
        return
      this.startupUid = uid
      if (this.coreIsReady) this.coreReady()
    } catch (error) {
      reportFrontendError('latency', error, 'Startup check could not start')
    }
  }
  coreReady() {
    this.coreIsReady = true
    if (!this.startupUid) return
    const uid = this.startupUid
    this.startupUid = undefined
    if (this.seen.has(uid)) return
    this.seen.add(uid)
    this.added.add(uid)
    this.activated(uid)
  }

  imported(uid: string) {
    if (!delayManager.abysseEnabled || this.seen.has(uid)) return
    this.seen.add(uid)
    this.added.add(uid)
  }
  activated(uid: string) {
    if (!this.added.has(uid)) return
    this.ready.add(uid)
    void this.flush()
  }
  clear() {
    this.generation += 1
    this.startupUid = undefined
    clearTimeout(this.timer)
    this.added.clear()
    this.ready.clear()
    this.attempts.clear()
  }
  private async flush() {
    if (this.checking || !this.ready.size) return
    if (!delayManager.abysseEnabled) {
      this.clear()
      return
    }
    if (!delayManager.canStartPing) {
      clearTimeout(this.timer)
      this.timer = setTimeout(() => void this.flush(), 1000)
      return
    }
    clearTimeout(this.timer)
    this.checking = true
    let completed = false
    try {
      const profiles = await this.readProfiles()
      const uid = profiles.current
      if (!uid || !this.ready.has(uid)) return
      const view = await this.readView()
      const current = (await this.readProfiles()).current
      if (
        !delayManager.abysseEnabled ||
        current !== uid ||
        !this.ready.has(uid)
      )
        return
      delayManager.setProxyView(view)
      const groups = view.groups.map((group) => ({
        group: group.name,
        members: group.members
          .map((ref) => resolveMember(view, ref))
          .filter(isInteractableMember),
      }))
      if (!groups.length && view.global)
        groups.push({
          group: view.global.name,
          members: view.global.members
            .map((ref) => resolveMember(view, ref))
            .filter(isInteractableMember),
        })
      if (await delayManager.checkGroupsDelay(groups, 8000)) {
        this.added.delete(uid)
        this.ready.delete(uid)
        this.attempts.delete(uid)
        completed = true
      } else {
        // Providers may still be loading immediately after a successful activation.
        const attempts = (this.attempts.get(uid) ?? 0) + 1
        this.attempts.set(uid, attempts)
        if (attempts < 30)
          this.timer = setTimeout(() => void this.flush(), 1000)
        else this.ready.delete(uid)
      }
    } catch (error) {
      reportFrontendError(
        'latency',
        error,
        'Initial subscription check could not start',
      )
      // Retry requires a new successful activation, never a background retry loop.
      this.ready.clear()
    } finally {
      this.checking = false
      if (completed && this.ready.size)
        this.timer = setTimeout(() => void this.flush(), 1000)
    }
  }
}

export const subscriptionPing = new SubscriptionPing(
  () => getProfiles(),
  () => getProxyView(),
  () => claimStartupPing(),
)
