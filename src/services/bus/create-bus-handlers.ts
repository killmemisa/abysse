import type { VergeEventPayloads } from '@/services/contract'
import { forgetShownStartupError } from '@/services/notice-handlers'
import type { AppStoreAction } from '@/store/app-state'
import { receiveAppUpdate } from '@/store/app-update'
import { invalidateKillSwitchState } from '@/store/kill-switch'

import { deliverCoreInterruption } from './core-interruption'

/** Frontend-internal event: home test card → test items. Not in the backend contract. */
export const TEST_ALL_EVENT = 'verge://test-all'

type BusEventName = keyof VergeEventPayloads | typeof TEST_ALL_EVENT

type BusHandlers = {
  [Name in BusEventName]: (
    payload: Name extends keyof VergeEventPayloads
      ? VergeEventPayloads[Name]
      : null,
  ) => void
}

export interface BusHandlerDeps {
  subscriptionAdded: (uid: string) => void
  profileActivated: (uid: string) => void
  dispatch: (action: AppStoreAction) => void
  /** Notice-table entry point; layout owns t/navigate wiring. */
  handleNotice: (payload: [string, string]) => void
  revalidateKeys: (keys: readonly string[]) => void
  revalidateRoutingModules: (profileUid?: string) => void
  /** Re-read the backend pending-failure snapshot into the store. */
  readPendingFailures: () => void
  /** Re-read the run-state snapshot into the store. */
  readRunState: () => void
  /** The core interruption notice was clicked; layout owns navigation. */
  showVpnStatus: () => void
}

/**
 * Pure per-event handler table for the bus. Handlers may trigger documented
 * side effects (SWR revalidation, notice toasts) but write store state only
 * through dispatched pure actions. Created exactly once per bus mount; the
 * throttles below live in the returned closure, mirroring the previous
 * scattered listeners.
 */
export const createEventBus = (deps: BusHandlerDeps) => {
  let lastProfileId: string | null = null
  let lastProfileChangeTime = 0
  let lastProxyRefreshTime = 0
  const refreshThrottle = 800

  const handleProfileChanged = (newProfileId: string) => {
    deps.revalidateRoutingModules(newProfileId)
    const now = Date.now()
    if (
      lastProfileId === newProfileId &&
      now - lastProfileChangeTime < refreshThrottle
    ) {
      return
    }
    lastProfileId = newProfileId
    lastProfileChangeTime = now
    deps.revalidateKeys(['getProfiles', 'getProviderSettings'])
  }

  const handleRefreshProxyConfig = () => {
    deps.revalidateRoutingModules()
    const now = Date.now()
    if (now - lastProxyRefreshTime <= refreshThrottle) return
    lastProxyRefreshTime = now
    deps.revalidateKeys(['getProxyView'])
  }

  const handlers: BusHandlers = {
    'abysse://core-interrupted': (event) => {
      invalidateKillSwitchState()
      deliverCoreInterruption(event)
    },
    'abysse://show-vpn-status': () => deps.showVpnStatus(),
    'abysse://app-update-changed': (state) => receiveAppUpdate(state),
    'abysse://subscription-added': (uid) => deps.subscriptionAdded(uid),
    'abysse://profile-activated': (uid) => {
      deps.profileActivated(uid)
      deps.revalidateRoutingModules()
    },
    'verge://refresh-clash-config': () => {
      invalidateKillSwitchState()
      deps.revalidateRoutingModules()
      deps.revalidateKeys([
        'getProxyView',
        'getVersion',
        'getClashConfig',
        'getClashInfo',
        'getClashMode',
        'getRuntimeConfig',
        'getServerDescriptions',
        'getServerMarks',
        'getRules',
        'getRuleProviders',
      ])
    },
    'verge://refresh-verge-config': () => {
      invalidateKillSwitchState()
      deps.revalidateKeys([
        'getVergeConfig',
        'getSystemProxy',
        'getAutoProxy',
        'getProviderSettings',
      ])
    },
    'verge://refresh-profiles': () => {
      deps.revalidateRoutingModules()
      deps.revalidateKeys(['getProfiles', 'getProviderSettings'])
    },
    'verge://refresh-proxy-config': handleRefreshProxyConfig,
    'verge://notice-message': (payload) => deps.handleNotice(payload),
    'profile-changed': handleProfileChanged,
    'verge://timer-updated': (uid) =>
      deps.dispatch({ type: 'profileUpdate/timerTick', uid }),
    'profile-update-started': ({ uid }) =>
      deps.dispatch({ type: 'profileUpdate/started', uid }),
    'profile-update-completed': ({ uid }) => {
      deps.dispatch({ type: 'profileUpdate/completed', uid })
      deps.revalidateRoutingModules(uid)
      deps.revalidateKeys(['getProfiles', 'getProviderSettings'])
    },
    'verge://run-state-changed': (payload) => {
      invalidateKillSwitchState()
      deps.dispatch({ type: 'runState/loaded', runState: payload })
      deps.revalidateRoutingModules()
      // A running core resolves every failure shown before it.
      if (payload.mode !== 'NotRunning') forgetShownStartupError()
    },
    'verge://pending-failures-changed': () => deps.readPendingFailures(),
    [TEST_ALL_EVENT]: () => deps.dispatch({ type: 'testAll/requested' }),
  }

  const onSubscribed = () => {
    // Run state is read after subscribing so an event racing the store's
    // initial read cannot leave a stale snapshot behind.
    deps.readRunState()
    deps.revalidateRoutingModules()
    deps.revalidateKeys(['getVergeConfig'])
    deps.readPendingFailures()
    deps.handleNotice(['dns_override::auto_disabled', ''])
    deps.handleNotice(['enhance::discarded_keys', ''])
    deps.handleNotice(['service_core::sidecar_fallback', ''])
    deps.handleNotice(['service_core::repair_required', ''])
    deps.handleNotice(['service_core::app_data_not_owned', ''])
    deps.handleNotice(['core_start::error', ''])
    deps.handleNotice(['import_sub_url::confirm', ''])
  }

  const onWindowFocus = () => {
    deps.handleNotice(['core_start::error', ''])
  }

  return { handlers, onSubscribed, onWindowFocus }
}
