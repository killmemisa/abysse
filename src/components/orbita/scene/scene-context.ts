import { createContext, use } from 'react'

import type { SpaceEngine } from './engine'

export const SceneContext = createContext<SpaceEngine | null>(null)

/** The live scene, or null while WebGL 2 is unavailable or the engine is starting. */
export const useOrbitaScene = () => use(SceneContext)
