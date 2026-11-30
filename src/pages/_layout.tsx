import { ThemeProvider } from '@mui/material'
import dayjs from 'dayjs'
import relativeTime from 'dayjs/plugin/relativeTime'
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Outlet, useLocation, useNavigate } from 'react-router'

import '@/components/abysse/abysse.css'
import '@/components/abysse/studio.css'
import { useAppearance } from '@/components/abysse/appearance'
import { ServiceOnboarding } from '@/components/abysse/service-onboarding'
import { AbysseSidebar } from '@/components/abysse/sidebar'
import { useSidebarStyle } from '@/components/abysse/sidebar-style'
import { AbysseTitlebar } from '@/components/abysse/titlebar'
import { useWorkspaceMotion } from '@/components/abysse/use-workspace-motion'
import { BaseErrorBoundary, BaseLoading } from '@/components/base'
import { DeepLinkImportDialog } from '@/components/layout/deep-link-import-dialog'
import { NoticeManager } from '@/components/layout/notice-manager'
import { ServiceMigrationDialog } from '@/components/layout/service-migration-dialog'
import { SysproxyPrivilegeDialog } from '@/components/layout/sysproxy-privilege-dialog'
import { WindowResizeHandles } from '@/components/layout/window-controller'
import { MonoGlassTone } from '@/components/orbita/glass-tone'
import '@/components/orbita/orbita.css'
import '@/components/orbita/monochrome.css'
import '@/components/orbita/y2k.css'
import type {
  SceneConnection,
  SceneShot,
} from '@/components/orbita/scene/engine'
import { OrbitaScene } from '@/components/orbita/scene/orbita-scene'
import { OrbitaShellContext } from '@/components/orbita/shell'
import { useI18n } from '@/hooks/use-i18n'
import { useNetworkLookupOnConnect } from '@/hooks/use-network-lookup-on-connect'
import { useServiceOnboarding } from '@/hooks/use-service-onboarding'
import { useVerge } from '@/hooks/use-verge'
import { useEventBus } from '@/services/bus'
import { handleNoticeMessage } from '@/services/notice-handlers'
import { watchCoreInterruptions } from '@/store/core-interruption'
import {
  installSmoothWheel,
  setSmoothWheelEnabled,
  stopSmoothWheel,
} from '@/utils/smooth-wheel'

import {
  useCustomTheme,
  useLoadingOverlay,
  usePendingFailures,
} from './_layout/hooks'
import { ModuleDraftsProvider } from './_layout/module-drafts'
import {
  isSettingsTool,
  navigationItems,
  settingsTools,
} from './_navigation-meta'

import 'dayjs/locale/ru'
import 'dayjs/locale/zh-cn'
import 'dayjs/locale/zh-tw'

dayjs.extend(relativeTime)

// Interface language codes that dayjs names differently.
const DAYJS_LOCALES: Record<string, string> = { zh: 'zh-cn', zhtw: 'zh-tw' }

/** Screens built on the Orbita stage; the rest keep the older page container. */
const STAGE_SHOTS: Record<string, SceneShot> = {
  [navigationItems.home.path]: 'home',
  [navigationItems.connections.path]: 'connections',
  [navigationItems.region.path]: 'connections',
  [navigationItems.logs.path]: 'logs',
  [navigationItems.settings.path]: 'settings',
  // The tools open from Settings and keep its shot of the planet.
  ...Object.fromEntries(
    settingsTools.map((tool) => [tool.path, 'settings' as const]),
  ),
}
const PAGE_SHOTS: Record<string, SceneShot> = {
  ...STAGE_SHOTS,
  [navigationItems.profiles.path]: 'profiles',
  [navigationItems.modules.path]: 'routing',
}

export default function Layout() {
  const { t } = useTranslation()
  const { theme } = useCustomTheme()
  const { verge } = useVerge()
  const { switchLanguage } = useI18n()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const pageRef = useRef<HTMLDivElement>(null)
  const appearance = useAppearance()
  const sidebarStyle = useSidebarStyle()
  useWorkspaceMotion(pageRef, pathname, appearance.abysse_cosmic_enabled)
  const serviceSetup = useServiceOnboarding()
  const modulesPage =
    !serviceSetup.active && pathname === navigationItems.modules.path
  const [phase, setPhase] = useState<SceneConnection>('off')
  const [heldShot, setHeldShot] = useState<SceneShot | null>(null)
  const shell = useMemo(() => ({ setPhase, setShot: setHeldShot }), [])
  const routeShot: SceneShot = serviceSetup.active
    ? 'home'
    : (PAGE_SHOTS[pathname] ?? 'home')
  const onStage = !serviceSetup.active && pathname in STAGE_SHOTS
  useLoadingOverlay(Boolean(theme))
  const handleNotice = useCallback(
    (payload: [string, string]) => {
      try {
        handleNoticeMessage(payload[0], payload[1], t, navigate)
      } catch (error) {
        console.error('[Notice] Failed:', error)
      }
    },
    [t, navigate],
  )

  const showVpnStatus = useCallback(() => {
    void navigate(navigationItems.home.path)
  }, [navigate])

  useEventBus(handleNotice, showVpnStatus)
  usePendingFailures()
  useNetworkLookupOnConnect()
  useEffect(() => watchCoreInterruptions(), [])
  useEffect(() => installSmoothWheel(), [])
  useEffect(
    () => setSmoothWheelEnabled(appearance.abysse_cosmic_enabled),
    [appearance.abysse_cosmic_enabled],
  )
  useEffect(() => stopSmoothWheel(), [pathname])
  useEffect(() => {
    if (!verge?.language) return
    dayjs.locale(DAYJS_LOCALES[verge.language] ?? verge.language)
    switchLanguage(verge.language)
  }, [verge?.language, switchLanguage])
  return (
    <ThemeProvider theme={theme}>
      <NoticeManager />
      <DeepLinkImportDialog />
      {!serviceSetup.active && <ServiceMigrationDialog />}
      {!serviceSetup.active && <SysproxyPrivilegeDialog />}
      <div
        className="abysse-shell"
        data-theme={theme.palette.mode}
        data-sidebar={sidebarStyle}
      >
        <WindowResizeHandles />
        <MonoGlassTone />
        {!serviceSetup.active && <AbysseSidebar />}
        <div
          className="abysse-main orbita"
          data-orbita-scene={
            (modulesPage && appearance.abysse_cosmic_enabled) || undefined
          }
        >
          <OrbitaScene
            shot={heldShot ?? routeShot}
            planet="atlas"
          >
            <OrbitaShellContext value={shell}>
              <div className="app" data-page={routeShot} data-phase={phase}>
                <AbysseTitlebar />
                <div
                  data-orbita-stage={modulesPage || undefined}
                  data-tool={isSettingsTool(pathname) || undefined}
                  ref={pageRef}
                  className={
                    onStage
                      ? 'stage'
                      : `abysse-page ${serviceSetup.active ? 'is-home' : ''}`
                  }
                >
                  <BaseErrorBoundary>
                    {serviceSetup.active ? (
                      <ServiceOnboarding setup={serviceSetup} />
                    ) : (
                      <ModuleDraftsProvider>
                        <Suspense fallback={<BaseLoading />}>
                          <Outlet />
                        </Suspense>
                      </ModuleDraftsProvider>
                    )}
                  </BaseErrorBoundary>
                </div>
              </div>
            </OrbitaShellContext>
          </OrbitaScene>
        </div>
      </div>
    </ThemeProvider>
  )
}
