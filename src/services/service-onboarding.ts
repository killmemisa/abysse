import {
  getProfiles,
  getRuntimeState,
  getVergeConfig,
  installService,
  patchVergeConfig,
  repairService,
  restartApp,
  type RunState,
} from './cmds'
import { mutate } from './mutate'

export type ServiceSetupPhase =
  | 'checking'
  | 'installing'
  | 'starting'
  | 'connecting'
  | 'restarting'
export type ServiceSetupErrorCode =
  | 'stateUnavailable'
  | 'permissionDeclined'
  | 'serviceNotReady'
  | 'coreNotReady'
  | 'tunNotReady'
  | 'restartIncomplete'
  | 'busy'

export class ServiceSetupError extends Error {
  constructor(
    readonly code: ServiceSetupErrorCode,
    detail?: string,
  ) {
    super(detail || code)
  }
}

const wait = () => new Promise((resolve) => setTimeout(resolve, 500))

// The backend refuses a save while another change of the settings or the core's start holds
// them; the card names that instead of passing the raw refusal on.
async function saveForSetup(patch: IVergeConfig) {
  await mutate(() => patchVergeConfig(patch), {
    id: 'patch-verge-config',
    errorNotice: false,
  }).catch((error: unknown) => {
    throw (error as { code?: unknown } | null)?.code === 'CONFIG_UPDATE_BUSY'
      ? new ServiceSetupError('busy')
      : error
  })
}

export const requiresServiceSetup = (state: RunState) =>
  state.service === 'notInstalled' && !state.opInFlight

export async function readServiceSetupState(
  readRunState = getRuntimeState,
): Promise<RunState> {
  for (let attempt = 0; attempt < 20; attempt++) {
    const state = await readRunState()
    if (state.service !== 'unknown' && !state.opInFlight) return state
    await wait()
  }
  throw new ServiceSetupError('stateUnavailable')
}

async function waitForRunningCore(initial: RunState): Promise<void> {
  let state = initial
  for (let attempt = 0; attempt <= 60; attempt++) {
    if (
      state.serviceUsable &&
      state.tunCapable &&
      !state.opInFlight &&
      (state.mode === 'Service' || (state.mode === 'Sidecar' && state.isAdmin))
    ) {
      return
    }
    if (attempt === 60) break
    await wait()
    state = await getRuntimeState()
  }
  throw new ServiceSetupError('coreNotReady')
}

async function enableTunForSetup(
  onPhase: (phase: ServiceSetupPhase) => void,
): Promise<void> {
  onPhase('connecting')
  await saveForSetup({ enable_tun_mode: true })
  const [config, state] = await Promise.all([
    getVergeConfig(),
    readServiceSetupState(),
  ])
  if (!config.enable_tun_mode || !state.tunCapable) {
    throw new ServiceSetupError('tunNotReady')
  }
}

export async function resumeServiceSetup(
  state: RunState,
  onPhase: (phase: ServiceSetupPhase) => void,
): Promise<boolean> {
  if (requiresServiceSetup(state)) return true
  const config = await getVergeConfig()
  if (!config.abysse_service_setup_pending) return false
  // An interrupted or canceled installation must not trigger UAC on startup.
  if (!state.serviceUsable || !state.tunCapable) return true

  // Service readiness precedes core startup. Recovery must never restart the app.
  onPhase('starting')
  await waitForRunningCore(state)
  const current = await getVergeConfig()
  // Without a subscription the tunnel would send everything directly, and a user who set the
  // Home button to the system proxy did not ask for the tunnel.
  if (
    !current.enable_tun_mode &&
    current.abysse_main_switch !== 'system_proxy' &&
    (await getProfiles()).current
  ) {
    await enableTunForSetup(onPhase)
  }
  await saveForSetup({ abysse_service_setup_pending: false })
  return false
}

export async function installServiceForSetup(
  onPhase: (phase: ServiceSetupPhase) => void,
) {
  onPhase('checking')
  const initial = await readServiceSetupState()
  await saveForSetup({ abysse_service_setup_pending: true })
  if (initial.service !== 'ready' || !initial.serviceUsable) {
    if (
      !requiresServiceSetup(initial) &&
      initial.service !== 'unavailable' &&
      initial.service !== 'versionMismatch'
    ) {
      throw new ServiceSetupError(
        'serviceNotReady',
        initial.serviceUnavailableReason || undefined,
      )
    }
    onPhase('installing')
    const { value: outcome } = await mutate(
      () => requiresServiceSetup(initial) ? installService() : repairService(),
      { id: requiresServiceSetup(initial) ? 'install-service' : 'repair-service', errorNotice: false },
    ).catch((error: unknown) => {
      throw (error as { code?: unknown } | null)?.code ===
        'SERVICE_ELEVATION_DECLINED'
        ? new ServiceSetupError('permissionDeclined')
        : error
    })
    if (outcome.status !== 'installed') {
      throw new ServiceSetupError('serviceNotReady', outcome.reason)
    }
  }

  onPhase('checking')
  let lastState: RunState | undefined
  for (let attempt = 0; attempt < 20; attempt++) {
    lastState = await getRuntimeState()
    if (
      lastState.service === 'ready' &&
      lastState.serviceUsable &&
      lastState.tunCapable &&
      !lastState.opInFlight
    ) {
      // The core still runs from this process until the restart, and a protected (kill switch)
      // configuration is refused outside the service. TUN is therefore enabled by the new
      // process once the service runs the core: the pending setup stays saved for
      // resumeServiceSetup, which never restarts, so there is no restart loop.
      onPhase('restarting')
      await mutate(() => restartApp(), {
        id: 'restart-app',
        errorNotice: false,
      })
      // The command only returns when native cleanup prevents the restart.
      throw new ServiceSetupError('restartIncomplete')
    }
    await wait()
  }
  throw new ServiceSetupError(
    'serviceNotReady',
    lastState?.serviceUnavailableReason || undefined,
  )
}
