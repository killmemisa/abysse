import { createContext, use } from 'react'

import type {
  RoutingModule,
  RoutingModulesView,
} from '@/services/routing-modules'

export type ModuleDraft = {
  original: RoutingModulesView
  modules: RoutingModule[]
  pending?: boolean
  stale?: boolean
  error?: string
}

type ModuleWorkspace = {
  uid: string | null
  select: (uid: string) => void
  drafts: ReadonlyMap<string, ModuleDraft>
  update: (uid: string, value: ModuleDraft | null) => void
}

export const ModuleDraftContext = createContext<ModuleWorkspace | null>(null)

export function useModuleDrafts() {
  const context = use(ModuleDraftContext)
  if (!context) throw new Error('ModuleDraftsProvider is required')
  return context
}
