import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate, useSearchParams } from 'react-router'

import { Segmented } from '@/components/orbita/segmented'
import { OrbitaIcon } from '@/components/profile/orbita-icon'
import { KillSwitchPanel } from '@/components/setting/kill-switch-panel'
import { LocalPortPanel } from '@/components/setting/local-port-panel'
import {
  SettingItem,
  SettingList,
} from '@/components/setting/mods/setting-comp'
import { SettingAbout } from '@/components/setting/setting-about'
import SettingClash from '@/components/setting/setting-clash'
import SettingCoreUpdates from '@/components/setting/setting-core-updates'
import SettingGeoData from '@/components/setting/setting-geodata'
import { SettingHwid } from '@/components/setting/setting-hwid'
import { SettingLogProtection } from '@/components/setting/setting-log-protection'
import SettingPing from '@/components/setting/setting-ping'
import { SettingRegion } from '@/components/setting/setting-region'
import { SettingServerAdvanced } from '@/components/setting/setting-server-advanced'
import { SettingSimpleMode } from '@/components/setting/setting-simple-mode'
import { SettingSubscriptionUpdates } from '@/components/setting/setting-subscription-updates'
import SettingSystem from '@/components/setting/setting-system'
import SettingVergeAdvanced from '@/components/setting/setting-verge-advanced'
import SettingVergeBasic from '@/components/setting/setting-verge-basic'
import { useSimpleMode } from '@/hooks/use-simple-mode'
import { openLogsDir } from '@/services/cmds'
import { showNotice } from '@/services/notice-service'

import { navigationItems } from './_navigation-meta'

const TABS = ['general', 'network', 'look', 'core', 'tools', 'about'] as const
type Tab = (typeof TABS)[number]
const TAB_LABELS = {
  general: 'settings.orbita.tabs.general',
  network: 'settings.orbita.tabs.network',
  look: 'settings.orbita.tabs.look',
  core: 'settings.orbita.tabs.core',
  tools: 'settings.orbita.tabs.tools',
  about: 'settings.orbita.tabs.about',
} as const
const TOOLS = [
  { name: 'proxies', icon: 'grid', path: navigationItems.proxies.path },
  { name: 'rules', icon: 'sort', path: navigationItems.rules.path },
  {
    name: 'diagnostics',
    icon: 'bolt',
    path: navigationItems.diagnostics.path,
  },
] as const
// Links saved before the tabs were regrouped.
const FORMER: Record<string, Tab> = {
  system: 'general',
  appearance: 'look',
  advanced: 'tools',
}

const SettingPage = () => {
  const { t } = useTranslation()
  const [searchParams, setSearchParams] = useSearchParams()
  const navigate = useNavigate()
  const simple = useSimpleMode()
  const section = searchParams.get('section') || 'general'
  const wanted: Tab =
    TABS.find((name) => name === section) ?? FORMER[section] ?? 'general'
  // Simple mode hides the Tools tab; a link to it opens General.
  const tab: Tab = simple && wanted === 'tools' ? 'general' : wanted
  const tabs = simple ? TABS.filter((name) => name !== 'tools') : TABS

  useEffect(() => {
    if (simple && wanted === 'tools')
      setSearchParams({ section: 'general' }, { replace: true })
  }, [simple, wanted, setSearchParams])

  const onError = (err: any) => {
    showNotice.error(err)
  }

  return (
    <section
      className="page page-settings is-current"
      aria-label={t('settings.page.title')}
    >
      <header className="page-head">
        <div>
          <h2>{t('settings.page.title')}</h2>
          <p>{t('settings.orbita.summary')}</p>
        </div>
      </header>
      <Segmented
        className="tabs"
        label={t('settings.orbita.tabsLabel')}
        value={tab}
        options={tabs.map((value) => ({
          value,
          label: t(TAB_LABELS[value]),
        }))}
        onChange={(value) =>
          setSearchParams({ section: value }, { replace: true })
        }
      />
      <div className="settings-body" role="tabpanel" key={tab} data-tab={tab}>
        {tab === 'general' && (
          <>
            <SettingList>
              <SettingSimpleMode onError={onError} />
              {!simple && <SettingServerAdvanced onError={onError} />}
              <SettingSystem part="general" onError={onError} />
              <SettingVergeBasic part="general" onError={onError} />
            </SettingList>
            <SettingList title={t('settings.orbita.region.title')}>
              <SettingVergeBasic part="language" onError={onError} />
              <SettingRegion />
            </SettingList>
            <SettingSubscriptionUpdates>
              <SettingHwid />
            </SettingSubscriptionUpdates>
            <SettingList title={t('settings.orbita.groups.journals')}>
              <SettingLogProtection />
              <SettingItem
                onClick={openLogsDir}
                label={t(
                  'settings.components.verge.advanced.fields.openLogsDir',
                )}
              />
            </SettingList>
          </>
        )}
        {tab === 'network' && (
          <>
            <SettingSystem part="network" onError={onError} />
            <KillSwitchPanel />
            {!simple && <LocalPortPanel />}
            {!simple && <SettingClash part="network" onError={onError} />}
          </>
        )}
        {tab === 'look' && <SettingVergeBasic part="look" onError={onError} />}
        {tab === 'core' && (
          <>
            <SettingCoreUpdates />
            <SettingGeoData />
            <SettingPing />
            <SettingClash part="core" onError={onError} />
          </>
        )}
        {tab === 'tools' && (
          <>
            <SettingList title={t('settings.orbita.groups.sections')}>
              {TOOLS.map(({ name, icon, path }) => (
                <button
                  key={name}
                  type="button"
                  className="srow-set srow-link"
                  onClick={() => navigate(path)}
                >
                  <span className="srow-ic">
                    <OrbitaIcon name={icon} />
                  </span>
                  <span className="srow-set-copy">
                    <strong>{t(`settings.orbita.tools.${name}.title`)}</strong>
                    <small>{t(`settings.orbita.tools.${name}.hint`)}</small>
                  </span>
                  <OrbitaIcon name="chevron" />
                </button>
              ))}
            </SettingList>
            <SettingVergeAdvanced />
            <SettingList title={t('settings.orbita.groups.extra')}>
              <SettingVergeBasic part="tools" onError={onError} />
            </SettingList>
          </>
        )}
        {tab === 'about' && <SettingAbout onError={onError} />}
      </div>
    </section>
  )
}

export default SettingPage
