import { useCallback, useEffect, useRef, useState } from 'react'

import {
  installServiceForSetup,
  readServiceSetupState,
  resumeServiceSetup,
  type ServiceSetupPhase,
} from '@/services/service-onboarding'
import { useAppReads } from '@/store/app-store-context'
import getSystem from '@/utils/get-system'

type SetupStatus = ServiceSetupPhase | 'required' | 'complete' | 'error'

export function useServiceOnboarding() {
  const { readRunState } = useAppReads()
  const [status, setStatus] = useState<SetupStatus>(() =>
    ['windows', 'macos'].includes(getSystem()) ? 'checking' : 'complete',
  )
  const [error, setError] = useState<unknown>()
  const [installationRequired, setInstallationRequired] = useState(false)
  const inFlightRef = useRef(false)
  const mountedRef = useRef(false)

  const check = useCallback(async () => {
    if (inFlightRef.current) return
    inFlightRef.current = true
    setError(undefined)
    setStatus('checking')
    try {
      const state = await readServiceSetupState(readRunState)
      if (!mountedRef.current) return
      const required = await resumeServiceSetup(state, (phase) => {
        if (mountedRef.current) setStatus(phase)
      })
      if (!mountedRef.current) return
      setInstallationRequired(required)
      setStatus(required ? 'required' : 'complete')
    } catch (cause) {
      if (!mountedRef.current) return
      setError(cause)
      setStatus('error')
    } finally {
      inFlightRef.current = false
    }
  }, [readRunState])

  useEffect(() => {
    mountedRef.current = true
    if (['windows', 'macos'].includes(getSystem())) void check()
    return () => {
      mountedRef.current = false
    }
  }, [check])

  const install = useCallback(async () => {
    if (inFlightRef.current) return
    inFlightRef.current = true
    setError(undefined)
    try {
      await installServiceForSetup((phase) => {
        if (mountedRef.current) setStatus(phase)
      })
    } catch (cause) {
      if (!mountedRef.current) return
      setError(cause)
      setStatus('error')
    } finally {
      inFlightRef.current = false
    }
  }, [])

  return {
    active: status !== 'complete',
    status,
    error,
    installationRequired,
    retry: installationRequired ? install : check,
    install,
  }
}
