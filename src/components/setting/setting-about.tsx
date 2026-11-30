import { useTranslation } from 'react-i18next'

import brandIcon from '@/assets/image/orbita-brand.png'
import { StudioIcon } from '@/components/abysse/studio-icon'
import { TooltipIcon } from '@/components/base'
import { showNotice } from '@/services/notice-service'
import { REPOSITORY_URL, UPSTREAM_URL } from '@/services/repository'
import { openExternalUrl } from '@/utils/open-external-url'
import { version } from '@root/package.json'

import { AppUpdateItems } from './mods/app-update-items'
import { SettingItem, SettingList } from './mods/setting-comp'

const KEY = 'settings.orbita.about'

/** «About Abysse»: the version, its updates, and where the project lives. */
export function SettingAbout({
  onError,
}: {
  onError?: (error: Error) => void
}) {
  const { t } = useTranslation()
  const copyVersion = () =>
    void navigator.clipboard.writeText(`v${version}`).then(() => {
      showNotice.success(
        'settings.components.verge.advanced.notifications.versionCopied',
        1000,
      )
    })
  const repository = REPOSITORY_URL
  return (
    <>
      <SettingList>
        <div className="srow-set about-head">
          <div className="abysse-brand-symbol" aria-hidden="true">
            <img src={brandIcon} alt="" />
          </div>
          <span className="srow-set-copy">
            <strong>
              {import.meta.env.VITE_ABYSSE_ALPHA === 'true'
                ? 'Abysse Alpha'
                : 'Abysse'}
              <span className="chip">v{version}</span>
            </strong>
            <small>{t('home.abysse.tagline')}</small>
          </span>
          <TooltipIcon
            onClick={copyVersion}
            title={t('settings.components.verge.advanced.actions.copyVersion')}
          >
            <StudioIcon name="copy" />
          </TooltipIcon>
        </div>
      </SettingList>
      <SettingList title={t(`${KEY}.update`)}>
        <AppUpdateItems onError={onError} />
      </SettingList>
      <SettingList title={t(`${KEY}.project`)}>
        {repository && (
          <>
            <SettingItem
              label={t(`${KEY}.source`)}
              secondary={repository.replace('https://', '')}
              onClick={() => openExternalUrl(repository)}
            />
            <SettingItem
              label={t(`${KEY}.license`)}
              secondary="GPL-3.0"
              onClick={() => openExternalUrl(`${repository}/blob/HEAD/LICENSE`)}
            />
            <SettingItem
              label={t(`${KEY}.privacy`)}
              secondary={t(`${KEY}.privacyHint`)}
              onClick={() =>
                openExternalUrl(`${repository}/blob/HEAD/PRIVACY.md`)
              }
            />
            <SettingItem
              label={t(`${KEY}.security`)}
              secondary={t(`${KEY}.securityHint`)}
              onClick={() => openExternalUrl(`${repository}/security`)}
            />
          </>
        )}
        <SettingItem
          label={t('settings.components.verge.advanced.fields.upstreamProject')}
          onClick={() => openExternalUrl(UPSTREAM_URL)}
        />
      </SettingList>
    </>
  )
}
