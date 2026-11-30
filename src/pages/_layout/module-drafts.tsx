import { useCallback, useMemo, useState, type ReactNode } from 'react'

import { ModuleDraftContext, type ModuleDraft } from './module-draft-context'

export function ModuleDraftsProvider({ children }: { children: ReactNode }) {
  const [uid, setUid] = useState<string | null>(null)
  const [drafts, setDrafts] = useState(() => new Map<string, ModuleDraft>())
  const update = useCallback((key: string, value: ModuleDraft | null) => {
    setDrafts((previous) => {
      const next = new Map(previous)
      if (value) next.set(key, value)
      else next.delete(key)
      return next
    })
  }, [])
  const workspace = useMemo(
    () => ({ uid, select: setUid, drafts, update }),
    [uid, drafts, update],
  )
  return <ModuleDraftContext value={workspace}>{children}</ModuleDraftContext>
}
