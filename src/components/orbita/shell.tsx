import { createContext, use, useEffect } from 'react'

import type { SceneConnection, SceneShot } from './scene/engine'

export type OrbitaShell = {
  /** The home screen reports the connection so the shell can style what depends on it. */
  setPhase: (phase: SceneConnection) => void
  /** A screen can hold the camera on its own shot (the server list); null returns it to the route's. */
  setShot: (shot: SceneShot | null) => void
}

export const OrbitaShellContext = createContext<OrbitaShell>({
  setPhase: () => {},
  setShot: () => {},
})

export const useOrbitaShell = () => use(OrbitaShellContext)

/** Reports the phase while the calling screen is mounted, and "off" once it leaves. */
export function useOrbitaPhase(phase: SceneConnection) {
  const { setPhase } = useOrbitaShell()
  useEffect(() => {
    setPhase(phase)
  }, [phase, setPhase])
  useEffect(() => () => setPhase('off'), [setPhase])
}
