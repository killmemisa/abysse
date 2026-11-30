import { afterEach, beforeEach, expect, it, vi } from 'vitest'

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
import {
  installServiceForSetup,
  readServiceSetupState,
  requiresServiceSetup,
  resumeServiceSetup,
} from './service-onboarding'

vi.mock('./cmds', () => ({
  getProfiles: vi.fn(),
  getRuntimeState: vi.fn(),
  getVergeConfig: vi.fn(),
  installService: vi.fn(),
  patchVergeConfig: vi.fn(),
  repairService: vi.fn(),
  restartApp: vi.fn(),
}))

const missing = {
  service: 'notInstalled',
  serviceUsable: false,
  opInFlight: false,
} as RunState
const ready = {
  mode: 'Service',
  service: 'ready',
  serviceUsable: true,
  tunCapable: true,
  opInFlight: false,
} as RunState

let savedConfig: IVergeConfig

beforeEach(() => {
  vi.resetAllMocks()
  savedConfig = { enable_tun_mode: false }
  vi.mocked(getVergeConfig).mockImplementation(async () => ({ ...savedConfig }))
  vi.mocked(patchVergeConfig).mockImplementation(async (patch) => {
    Object.assign(savedConfig, patch)
  })
  vi.mocked(getProfiles).mockResolvedValue({ current: 'subscription' })
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

it('only asks to install when absence has been confirmed', () => {
  expect(requiresServiceSetup(missing)).toBe(true)
  for (const service of [
    'unknown',
    'ready',
    'unavailable',
    'versionMismatch',
  ] as const) {
    expect(requiresServiceSetup({ ...missing, service })).toBe(false)
  }
  expect(requiresServiceSetup({ ...missing, opInFlight: true })).toBe(false)
})

it('waits for initial discovery instead of treating unknown as not installed', async () => {
  vi.mocked(getRuntimeState)
    .mockResolvedValueOnce({ ...missing, service: 'unknown' })
    .mockResolvedValueOnce(ready)
  const result = readServiceSetupState()
  await vi.runAllTimersAsync()
  await expect(result).resolves.toEqual(ready)
  expect(installService).not.toHaveBeenCalled()
})

it('does not install or restart after a failed state check', async () => {
  vi.mocked(getRuntimeState).mockRejectedValue(new Error('IPC unavailable'))
  await expect(installServiceForSetup(vi.fn())).rejects.toThrow(
    'IPC unavailable',
  )
  expect(installService).not.toHaveBeenCalled()
  expect(restartApp).not.toHaveBeenCalled()
})

it('keeps a canceled UAC retryable and restarts only after the service is usable', async () => {
  vi.mocked(getRuntimeState).mockResolvedValue(missing)
  vi.mocked(installService).mockRejectedValueOnce(new Error('UAC canceled'))
  await expect(installServiceForSetup(vi.fn())).rejects.toThrow('UAC canceled')
  expect(restartApp).not.toHaveBeenCalled()

  vi.mocked(installService).mockResolvedValue({ status: 'installed' })
  vi.mocked(getRuntimeState)
    .mockResolvedValueOnce(missing)
    .mockResolvedValueOnce({ ...ready, opInFlight: true })
    .mockResolvedValue(ready)
  vi.mocked(restartApp).mockResolvedValue(null)
  const phase = vi.fn()
  const result = expect(installServiceForSetup(phase)).rejects.toMatchObject({
    code: 'restartIncomplete',
  })
  await vi.runAllTimersAsync()
  await result
  expect(installService).toHaveBeenCalledTimes(2)
  expect(restartApp).toHaveBeenCalledTimes(1)
  expect(phase.mock.calls.map(([value]) => value)).toEqual([
    'checking',
    'installing',
    'checking',
    'restarting',
  ])
})

it('names a declined administrator prompt instead of passing on the raw failure', async () => {
  vi.mocked(getRuntimeState).mockResolvedValue(missing)
  vi.mocked(installService).mockRejectedValue({
    code: 'SERVICE_ELEVATION_DECLINED',
    detail: 'the administrator prompt was declined',
  })
  await expect(installServiceForSetup(vi.fn())).rejects.toMatchObject({
    code: 'permissionDeclined',
    message: 'permissionDeclined',
  })
})

it('names a busy settings update instead of passing on the raw failure', async () => {
  vi.mocked(getRuntimeState).mockResolvedValue(missing)
  vi.mocked(patchVergeConfig).mockRejectedValue({
    code: 'CONFIG_UPDATE_BUSY',
    detail: 'configuration update is already running',
  })
  await expect(installServiceForSetup(vi.fn())).rejects.toMatchObject({
    code: 'busy',
    message: 'busy',
  })
  expect(installService).not.toHaveBeenCalled()
})

it('does not accept Sidecar fallback as successful TUN setup', async () => {
  vi.mocked(getRuntimeState).mockResolvedValue(missing)
  vi.mocked(installService).mockResolvedValue({
    status: 'sidecar',
    reason: 'Service verification failed',
  })
  await expect(installServiceForSetup(vi.fn())).rejects.toMatchObject({
    code: 'serviceNotReady',
  })
  expect(restartApp).not.toHaveBeenCalled()
})

it('does not restart when installation reports success but readiness never arrives', async () => {
  vi.mocked(getRuntimeState).mockResolvedValue(missing)
  vi.mocked(installService).mockResolvedValue({ status: 'installed' })
  const result = expect(installServiceForSetup(vi.fn())).rejects.toMatchObject({
    code: 'serviceNotReady',
  })
  await vi.runAllTimersAsync()
  await result
  expect(restartApp).not.toHaveBeenCalled()
})

it('retries restart without reinstalling an already ready service', async () => {
  vi.mocked(getRuntimeState).mockResolvedValue(ready)
  vi.mocked(restartApp).mockRejectedValue(new Error('restart refused'))
  await expect(installServiceForSetup(vi.fn())).rejects.toThrow(
    'restart refused',
  )
  expect(installService).not.toHaveBeenCalled()
  expect(repairService).not.toHaveBeenCalled()
  expect(restartApp).toHaveBeenCalledOnce()
})

it('can repair a partial installation on explicit retry', async () => {
  vi.mocked(getRuntimeState)
    .mockResolvedValueOnce({ ...missing, service: 'unavailable' })
    .mockResolvedValue(ready)
  vi.mocked(repairService).mockResolvedValue({ status: 'installed' })
  vi.mocked(restartApp).mockRejectedValue(new Error('restart refused'))
  await expect(installServiceForSetup(vi.fn())).rejects.toThrow(
    'restart refused',
  )
  expect(installService).not.toHaveBeenCalled()
  expect(repairService).toHaveBeenCalledOnce()
  expect(restartApp).toHaveBeenCalledOnce()
})

// The core still runs from the app right after the installation; a kill switch configuration
// is refused outside the service, so TUN waits for the process the restart brings up.
it('restarts onto the service before TUN, which the new process enables', async () => {
  vi.mocked(getRuntimeState).mockResolvedValue({ ...ready, mode: 'Sidecar' })
  vi.mocked(restartApp).mockResolvedValue(null)
  await expect(installServiceForSetup(vi.fn())).rejects.toMatchObject({
    code: 'restartIncomplete',
  })
  expect(patchVergeConfig).toHaveBeenCalledExactlyOnceWith({
    abysse_service_setup_pending: true,
  })
  expect(restartApp).toHaveBeenCalledOnce()
  expect(savedConfig.enable_tun_mode).toBe(false)

  const phase = vi.fn()
  await expect(resumeServiceSetup(ready, phase)).resolves.toBe(false)
  expect(savedConfig.enable_tun_mode).toBe(true)
  expect(savedConfig.abysse_service_setup_pending).toBe(false)
  expect(phase.mock.calls.map(([value]) => value)).toEqual([
    'starting',
    'connecting',
  ])
  expect(restartApp).toHaveBeenCalledOnce()
})

// A tunnel without a subscription sends everything directly while looking connected.
it('finishes the setup without TUN while there is no subscription', async () => {
  savedConfig.abysse_service_setup_pending = true
  vi.mocked(getProfiles).mockResolvedValue({ current: null })
  const phase = vi.fn()
  await expect(resumeServiceSetup(ready, phase)).resolves.toBe(false)
  expect(savedConfig.enable_tun_mode).toBe(false)
  expect(savedConfig.abysse_service_setup_pending).toBe(false)
  expect(phase.mock.calls.map(([value]) => value)).toEqual(['starting'])
})

it('finishes the setup without TUN when the Home button is set to the system proxy', async () => {
  savedConfig.abysse_service_setup_pending = true
  savedConfig.abysse_main_switch = 'system_proxy'
  await expect(resumeServiceSetup(ready, vi.fn())).resolves.toBe(false)
  expect(savedConfig.enable_tun_mode).toBe(false)
  expect(savedConfig.abysse_service_setup_pending).toBe(false)
})

it('keeps the setup pending when enabling TUN after the restart fails; a later start finishes', async () => {
  savedConfig.abysse_service_setup_pending = true
  let failTun = true
  vi.mocked(patchVergeConfig).mockImplementation(async (patch) => {
    if (patch.enable_tun_mode && failTun) {
      failTun = false
      throw new Error('TUN setup failed')
    }
    Object.assign(savedConfig, patch)
  })
  vi.mocked(getRuntimeState).mockResolvedValue(ready)
  await expect(resumeServiceSetup(ready, vi.fn())).rejects.toThrow(
    'TUN setup failed',
  )
  expect(savedConfig.abysse_service_setup_pending).toBe(true)
  await expect(resumeServiceSetup(ready, vi.fn())).resolves.toBe(false)
  expect(savedConfig.enable_tun_mode).toBe(true)
  expect(savedConfig.abysse_service_setup_pending).toBe(false)
  expect(restartApp).not.toHaveBeenCalled()
})

it('waits for TUN capability even if the service reports ready', async () => {
  vi.mocked(getRuntimeState).mockResolvedValue({ ...ready, tunCapable: false })
  const result = expect(installServiceForSetup(vi.fn())).rejects.toMatchObject({
    code: 'serviceNotReady',
  })
  await vi.runAllTimersAsync()
  await result
  expect(patchVergeConfig).toHaveBeenCalledExactlyOnceWith({
    abysse_service_setup_pending: true,
  })
  expect(restartApp).not.toHaveBeenCalled()
})

it('persists setup before installation and resumes TUN after an interrupted process', async () => {
  vi.mocked(getRuntimeState).mockResolvedValue(missing)
  vi.mocked(installService).mockRejectedValueOnce(
    new Error('process interrupted'),
  )
  await expect(installServiceForSetup(vi.fn())).rejects.toThrow(
    'process interrupted',
  )
  expect(savedConfig.abysse_service_setup_pending).toBe(true)
  expect(vi.mocked(patchVergeConfig).mock.invocationCallOrder[0]).toBeLessThan(
    vi.mocked(installService).mock.invocationCallOrder[0],
  )

  vi.mocked(getRuntimeState).mockResolvedValue(ready)
  await expect(resumeServiceSetup(ready, vi.fn())).resolves.toBe(false)
  expect(savedConfig.enable_tun_mode).toBe(true)
  expect(savedConfig.abysse_service_setup_pending).toBe(false)
  expect(installService).toHaveBeenCalledOnce()
  expect(restartApp).not.toHaveBeenCalled()

  // A new frontend after restart acknowledges the saved setup without a restart loop.
  await expect(resumeServiceSetup(ready, vi.fn())).resolves.toBe(false)
  expect(savedConfig.abysse_service_setup_pending).toBe(false)
  expect(restartApp).not.toHaveBeenCalled()
})

it('does not enable TUN for an existing user who turned it off', async () => {
  await expect(resumeServiceSetup(ready, vi.fn())).resolves.toBe(false)
  expect(savedConfig.enable_tun_mode).toBe(false)
  expect(patchVergeConfig).not.toHaveBeenCalled()
  expect(restartApp).not.toHaveBeenCalled()
})

it('keeps interrupted installation on the setup screen without automatic elevation', async () => {
  savedConfig.abysse_service_setup_pending = true
  for (const state of [
    missing,
    { ...missing, service: 'unavailable' } as RunState,
  ]) {
    await expect(resumeServiceSetup(state, vi.fn())).resolves.toBe(true)
  }
  expect(installService).not.toHaveBeenCalled()
  expect(repairService).not.toHaveBeenCalled()
  expect(restartApp).not.toHaveBeenCalled()
})

it('keeps the setup pending if reconciliation turned TUN back off after the restart', async () => {
  savedConfig.abysse_service_setup_pending = true
  vi.mocked(getRuntimeState).mockResolvedValue(ready)
  vi.mocked(patchVergeConfig).mockImplementation(async (patch) => {
    if (!patch.enable_tun_mode) Object.assign(savedConfig, patch)
  })
  await expect(resumeServiceSetup(ready, vi.fn())).rejects.toMatchObject({
    code: 'tunNotReady',
  })
  expect(savedConfig.abysse_service_setup_pending).toBe(true)
  expect(restartApp).not.toHaveBeenCalled()
})

it('waits for a starting core after process restart without restarting again', async () => {
  savedConfig = { enable_tun_mode: true, abysse_service_setup_pending: true }
  const starting = { ...ready, mode: 'NotRunning' } as RunState
  vi.mocked(getRuntimeState)
    .mockResolvedValueOnce(starting)
    .mockResolvedValueOnce(starting)
    .mockResolvedValue(ready)
  vi.mocked(restartApp).mockResolvedValue(null)
  const result = resumeServiceSetup(starting, vi.fn())
  await Promise.all([
    expect(result).resolves.toBe(false),
    vi.runAllTimersAsync(),
  ])
  expect(restartApp).not.toHaveBeenCalled()
  expect(patchVergeConfig).not.toHaveBeenCalledWith({ enable_tun_mode: true })
  expect(savedConfig.abysse_service_setup_pending).toBe(false)
})

it('restarts once with the setup saved, and later starts never restart again', async () => {
  vi.mocked(getRuntimeState).mockResolvedValue(ready)
  vi.mocked(restartApp).mockImplementation(async () => {
    expect(savedConfig.abysse_service_setup_pending).toBe(true)
    return null
  })
  await expect(installServiceForSetup(vi.fn())).rejects.toMatchObject({
    code: 'restartIncomplete',
  })
  for (let attempt = 0; attempt < 20; attempt++) {
    await expect(resumeServiceSetup(ready, vi.fn())).resolves.toBe(false)
  }
  expect(savedConfig.abysse_service_setup_pending).toBe(false)
  expect(restartApp).toHaveBeenCalledOnce()
})

it('keeps a slow core retryable without restarting or clearing unfinished setup', async () => {
  savedConfig = { enable_tun_mode: true, abysse_service_setup_pending: true }
  const starting = { ...ready, mode: 'NotRunning' } as RunState
  vi.mocked(getRuntimeState).mockResolvedValue(starting)
  const result = resumeServiceSetup(starting, vi.fn())
  await Promise.all([
    expect(result).rejects.toMatchObject({ code: 'coreNotReady' }),
    vi.runAllTimersAsync(),
  ])
  expect(savedConfig.abysse_service_setup_pending).toBe(true)
  expect(patchVergeConfig).not.toHaveBeenCalled()
  expect(restartApp).not.toHaveBeenCalled()

  await expect(resumeServiceSetup(ready, vi.fn())).resolves.toBe(false)
  expect(savedConfig.abysse_service_setup_pending).toBe(false)
  expect(restartApp).not.toHaveBeenCalled()
})

it('waits before restoring TUN when setup was interrupted before activation', async () => {
  savedConfig.abysse_service_setup_pending = true
  const starting = { ...ready, mode: 'NotRunning' } as RunState
  vi.mocked(getRuntimeState).mockResolvedValue(ready)
  const phase = vi.fn()
  const result = resumeServiceSetup(starting, phase)
  await vi.advanceTimersByTimeAsync(250)
  expect(patchVergeConfig).not.toHaveBeenCalled()
  await Promise.all([
    expect(result).resolves.toBe(false),
    vi.runAllTimersAsync(),
  ])
  expect(phase.mock.calls.map(([value]) => value)).toEqual([
    'starting',
    'connecting',
  ])
  expect(savedConfig.enable_tun_mode).toBe(true)
  expect(savedConfig.abysse_service_setup_pending).toBe(false)
  expect(restartApp).not.toHaveBeenCalled()
  expect(installService).not.toHaveBeenCalled()
})

it('does not restart if saving setup completion fails after the restart', async () => {
  savedConfig.abysse_service_setup_pending = true
  vi.mocked(getRuntimeState).mockResolvedValue(ready)
  const failure = { detail: 'Failed to save setup completion' }
  vi.mocked(patchVergeConfig).mockImplementation(async (patch) => {
    if (patch.abysse_service_setup_pending === false) throw failure
    Object.assign(savedConfig, patch)
  })
  await expect(resumeServiceSetup(ready, vi.fn())).rejects.toEqual(failure)
  expect(savedConfig.abysse_service_setup_pending).toBe(true)
  expect(restartApp).not.toHaveBeenCalled()
})
