import { useLockFn } from 'ahooks'
import { useState } from 'react'
import { updateRuleProvider } from 'tauri-plugin-mihomo-api'

import { useAppRefreshers, useRulesData } from '@/providers/app-data-context'
import { syncRuntimeProviders } from '@/services/cmds'
import { mutate } from '@/services/mutate'
import { showNotice } from '@/services/notice-service'

/** The rule sets of the configuration and their updates, by name. */
export function useRuleProviders() {
  const { ruleProviders } = useRulesData()
  const { refreshRules, refreshRuleProviders } = useAppRefreshers()
  const [updating, setUpdating] = useState<Record<string, boolean>>({})
  const providers = Object.entries(ruleProviders || {}).sort(([a], [b]) =>
    a.localeCompare(b),
  )

  const finish = async () => {
    await refreshRules()
    await refreshRuleProviders()
    void mutate(() => syncRuntimeProviders(), {
      id: 'sync-runtime-providers',
      errorNotice: false,
    })
  }

  const updateOne = useLockFn(async (name: string) => {
    setUpdating((prev) => ({ ...prev, [name]: true }))
    try {
      await mutate(() => updateRuleProvider(name), {
        id: `update-rule-provider-${name}`,
        errorNotice: false,
      })
      await finish()
      showNotice.success('rules.feedback.notifications.provider.updateSuccess', {
        name,
      })
    } catch (err) {
      showNotice.error('rules.feedback.notifications.provider.updateFailed', {
        name,
        message: String(err),
      })
    } finally {
      setUpdating((prev) => ({ ...prev, [name]: false }))
    }
  })

  const updateAll = useLockFn(async () => {
    const names = providers.map(([name]) => name)
    setUpdating(Object.fromEntries(names.map((name) => [name, true])))
    try {
      for (const name of names) {
        try {
          await mutate(() => updateRuleProvider(name), {
            id: `update-rule-provider-${name}`,
            errorNotice: false,
          })
        } catch (err) {
          console.error(`Rule provider ${name} failed to update`, err)
        }
        setUpdating((prev) => ({ ...prev, [name]: false }))
      }
      await finish()
      showNotice.success('rules.feedback.notifications.provider.allUpdated')
    } catch (err) {
      showNotice.error('rules.feedback.notifications.provider.genericError', {
        message: String(err),
      })
    } finally {
      setUpdating({})
    }
  })

  return {
    providers,
    updating,
    busy: Object.values(updating).some(Boolean),
    updateOne,
    updateAll,
  }
}
