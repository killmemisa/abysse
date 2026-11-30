import { useLockFn } from 'ahooks'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ToolHead } from '@/components/home/tool-head'
import { OrbitaIcon } from '@/components/profile/orbita-icon'
import { ProxyGroups } from '@/components/proxy/proxy-groups'
import { isMode, type Mode } from '@/components/proxy/proxy-modes'
import { useProfiles } from '@/hooks/use-profiles'
import {
  useAppRefreshers,
  useClashConfigData,
} from '@/providers/app-data-context'
import { patchClashMode, updateProxyChainConfigInRuntime } from '@/services/cmds'
import { mutate } from '@/services/mutate'
import { showNotice } from '@/services/notice-service'

const CHAIN_KEY = 'proxy-chain-mode-enabled'

const chainLeftOn = () => {
  try {
    return localStorage.getItem(CHAIN_KEY) === 'true'
  } catch {
    return false
  }
}

const ProxyPage = () => {
  const { t } = useTranslation()
  const { current } = useProfiles()
  const { clashConfig } = useClashConfigData()
  const { refreshClashConfig } = useAppRefreshers()
  const [chainOn, setChainOn] = useState(chainLeftOn)

  const normalizedMode = clashConfig?.mode?.toLowerCase()
  const mode: Mode = isMode(normalizedMode) ? normalizedMode : 'rule'

  const onChangeMode = useLockFn(async (next: Mode) => {
    try {
      // patchClashMode rejects when the core refuses the PATCH; say so instead of failing silently.
      await mutate(() => patchClashMode(next), {
        id: 'patch-clash-mode',
        errorNotice: false,
      })
      await refreshClashConfig()
    } catch (error) {
      showNotice.error(error)
    }
  })

  useEffect(() => {
    if (normalizedMode && !isMode(normalizedMode))
      onChangeMode('rule').catch(() => {})
  }, [normalizedMode, onChangeMode])

  // The chain editor of the old window is gone; a chain it left running can still be turned off.
  const offChain = useLockFn(async () => {
    try {
      const result = await mutate(() => updateProxyChainConfigInRuntime(null), {
        id: 'update-proxy-chain-runtime',
        errorNotice: false,
      })
      if (!result.ok) return
    } catch (error) {
      showNotice.error(error)
      return
    }
    try {
      localStorage.setItem(CHAIN_KEY, 'false')
    } catch {}
    setChainOn(false)
  })

  const title = t('settings.orbita.tools.proxies.title')
  return (
    <section className="page page-tool page-tool-groups is-current" aria-label={title}>
      <ToolHead
        title={title}
        summary={
          current?.name
            ? t('tools.groups.summary', { name: current.name })
            : t('tools.groups.summaryNoProfile')
        }
      />
      <ProxyGroups
        mode={mode}
        onModeChange={(next) => onChangeMode(next).catch(() => {})}
        notice={
          chainOn && (
            <div className="f-note tool-note" role="status">
              <OrbitaIcon name="alert" />
              <span>
                <strong>{t('tools.groups.chain.title')}.</strong>{' '}
                {t('tools.groups.chain.hint')}
              </span>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => offChain().catch(() => {})}
              >
                {t('tools.groups.chain.off')}
              </button>
            </div>
          )
        }
      />
    </section>
  )
}

export default ProxyPage
