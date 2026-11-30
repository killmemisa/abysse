import { useTranslation } from 'react-i18next'

import { ServiceIcon } from '@/components/connection/service-icon'
import { OrbitaSelect } from '@/components/orbita/orbita-select'
import type {
  BrowserChoice as BrowserOption,
  RuBrowserView,
} from '@/services/bindings'

import { ModuleIcon } from './module-icon'
import { browserIcon } from './module-presentation'

function useBrowserLabel() {
  const { t } = useTranslation()
  return (browser: BrowserOption) =>
    browser.id === 'yandex' ? t('modules.browser.yandexName') : browser.name
}

const browserPicture = (browser: BrowserOption) => (
  <ServiceIcon
    name={browserIcon(browser.id)}
    fallback={<ModuleIcon name="globe" />}
  />
)

/** The browser the card sends past the VPN, in the footer where other cards name what they match. */
export function BrowserPicker({
  view,
  disabled,
  onChoose,
  onOpen,
}: {
  view: RuBrowserView
  disabled: boolean
  onChoose: (id: string) => void
  onOpen: () => void
}) {
  const { t } = useTranslation()
  const label = useBrowserLabel()
  const chosen = view.browsers.find((browser) => browser.id === view.chosen)
  const options = view.browsers
    .filter((browser) => browser.installed || browser.id === view.chosen)
    .map((browser) => ({
      value: browser.id,
      label: label(browser),
      note: browser.installed ? undefined : t('modules.browser.notInstalled'),
      icon: browserPicture(browser),
    }))
  return (
    <OrbitaSelect
      className="rt-browser-select"
      triggerClassName="rt-browser-pick"
      label={t('modules.browser.label')}
      title={t('modules.presentation.names.ruBrowser')}
      hint={t('modules.browser.whole')}
      value={view.chosen}
      options={options}
      disabled={disabled}
      onChange={onChoose}
      onOpen={onOpen}
    >
      {chosen && browserPicture(chosen)}
      <span className="rt-browser-name">
        {chosen ? label(chosen) : view.chosen}
      </span>
      <ModuleIcon name="chevron-down" className="rt-browser-chev" />
    </OrbitaSelect>
  )
}

/** What to know of the chosen browser, under the route like the other cards' notes. */
export function BrowserNotes({ view }: { view: RuBrowserView }) {
  const { t } = useTranslation()
  const chosen = view.browsers.find((browser) => browser.id === view.chosen)
  return (
    <>
      {chosen && !chosen.installed && (
        <p className="rt-warn" data-browser-missing>
          <ModuleIcon name="alert" />
          <span>{t('modules.browser.missing')}</span>
        </p>
      )}
      {chosen?.systemDefault && (
        <p className="rt-warn" data-browser-default>
          <ModuleIcon name="alert" />
          <span>{t('modules.browser.systemDefault')}</span>
        </p>
      )}
      {view.chosen !== 'yandex' && (
        <p className="rt-off">{t('modules.browser.yandexToo')}</p>
      )}
    </>
  )
}
