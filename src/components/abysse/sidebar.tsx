import { useTranslation } from 'react-i18next'
import { NavLink, useLocation } from 'react-router'

import brandIcon from '@/assets/image/orbita-brand.png'
import { isSettingsTool, navigationItems } from '@/pages/_navigation-meta'
import { version } from '@root/package.json'

import { StudioIcon } from './studio-icon'
import { AbysseUpdateCard } from './update-card'

const connectionPages = [
  'home',
  'profiles',
  'modules',
  'connections',
  'region',
] as const
const appPages = ['logs', 'settings'] as const

export function AbysseSidebar() {
  const { t } = useTranslation()
  const { pathname } = useLocation()
  const link = (
    key: (typeof connectionPages)[number] | (typeof appPages)[number],
  ) => {
    const { path, label } = navigationItems[key]
    const name = t(label)
    const inSettings = key === 'settings' && isSettingsTool(pathname)
    return (
      <NavLink
        key={key}
        to={path}
        end
        aria-label={name}
        title={name}
        className={({ isActive }) =>
          `abysse-nav-item ${isActive || inSettings ? 'is-active' : ''}`
        }
      >
        <StudioIcon name={key} strokeWidth="1.6" />
        <span>{name}</span>
      </NavLink>
    )
  }
  return (
    <aside className="abysse-sidebar">
      <div className="abysse-brand" data-tauri-drag-region="true">
        <div className="abysse-brand-symbol">
          <img src={brandIcon} alt="" />
        </div>
        <div className="abysse-brand-copy">
          <strong>
            {import.meta.env.VITE_ABYSSE_ALPHA === 'true'
              ? 'Abysse Alpha'
              : 'Abysse'}
          </strong>
          <small>{t('home.abysse.tagline')}</small>
        </div>
      </div>
      <div className="abysse-nav-heading">
        {t('home.abysse.connectionSection')}
      </div>
      <nav
        className="abysse-nav-group"
        aria-label={t('home.abysse.connectionSection')}
      >
        {connectionPages.map(link)}
      </nav>
      <div className="abysse-sidebar-bottom">
        <div className="abysse-nav-heading">{t('home.abysse.appSection')}</div>
        <nav
          className="abysse-nav-group"
          aria-label={t('home.abysse.appSection')}
        >
          {appPages.map(link)}
        </nav>
        <AbysseUpdateCard />
        <div className="abysse-version">
          <span>ABYSSE</span>
          <span>{version}</span>
        </div>
      </div>
    </aside>
  )
}
