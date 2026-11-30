import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { useLocation } from 'react-router'

import { useWindowControls, useWindowDecorations } from '@/hooks/use-window'
import { navigationItems } from '@/pages/_navigation-meta'

import { StudioIcon } from './studio-icon'

export function AbysseTitlebar() {
  const { t } = useTranslation()
  const { pathname } = useLocation()
  const { decorated } = useWindowDecorations()
  const { minimize, toggleMaximize, close, maximized } = useWindowControls()
  if (decorated !== false) return null
  const page = Object.values(navigationItems).find(
    (item) => item.path === pathname,
  )
  return (
    <>
      <div className="abysse-titlebar" data-tauri-drag-region="true">
        <span className="abysse-page-announcement" aria-live="polite">
          {page ? t(page.label) : t('home.abysse.diagnostics')}
        </span>
      </div>
      {createPortal(
        <div
          className="abysse-window-controls"
          role="group"
          aria-label={t('layout.components.navigation.windowControls')}
        >
          <button
            type="button"
            onClick={minimize}
            aria-label={t('home.abysse.minimize')}
          >
            <StudioIcon name="minus" />
          </button>
          <button
            type="button"
            onClick={toggleMaximize}
            aria-label={
              maximized
                ? t('layout.components.navigation.restoreWindow')
                : t('home.abysse.maximize')
            }
          >
            <StudioIcon name={maximized ? 'restore' : 'square'} />
          </button>
          <button
            type="button"
            onClick={close}
            aria-label={t('shared.actions.close')}
          >
            <StudioIcon name="close" />
          </button>
        </div>,
        document.body,
      )}
    </>
  )
}
