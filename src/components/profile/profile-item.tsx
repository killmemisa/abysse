import './profile-dialog.css'

import { useSortable } from '@dnd-kit/react/sortable'
import { Typography } from '@mui/material'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { useLockFn } from 'ahooks'
import dayjs from 'dayjs'
import {
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
} from 'react'
import { useTranslation } from 'react-i18next'

import { BaseDialog } from '@/components/base'
import { EditorViewer } from '@/components/profile/editor-viewer'
import { GroupsEditorViewer } from '@/components/profile/groups-editor-viewer'
import { RulesEditorViewer } from '@/components/profile/rules-editor-viewer'
import { useEditorDocument } from '@/hooks/use-editor-document'
import { useRoutingModules } from '@/hooks/use-routing-modules'
import { useServerAdvanced } from '@/hooks/use-server-advanced'
import { useSimpleMode } from '@/hooks/use-simple-mode'
import { useVerge } from '@/hooks/use-verge'
import {
  getNextUpdateTime,
  patchProfile,
  readProfileFile,
  saveProfileFile,
  updateProfile,
  viewProfile,
} from '@/services/cmds'
import { mutate } from '@/services/mutate'
import { subscriptionErrorKey, showNotice } from '@/services/notice-service'
import {
  isSubscriptionProxyError,
  showProfileProxyFailure,
} from '@/services/subscription-proxy'
import {
  useProfileLoadingCache,
  useSetProfileLoading,
} from '@/store/app-store-context'
import { openExternalUrl } from '@/utils/open-external-url'
import parseTraffic from '@/utils/parse-traffic'
import { getSubscriptionInterval } from '@/utils/subscription-interval'
import { getSubscriptionRoute } from '@/utils/subscription-route'

import { EnhanceHint } from './enhance-hint'
import { FingerprintDialog } from './fingerprint-dialog'
import { fingerprintName } from './fingerprint-names'
import { OrbitaIcon } from './orbita-icon'
import {
  OrbitaMenu,
  type OrbitaMenuAnchor,
  type OrbitaMenuEntry,
} from './orbita-menu'
import { profileFailure, safeProfileText } from './profile-feedback'
import { ProxiesEditorViewer } from './proxies-editor-viewer'
import { QrViewer } from './qr-viewer'

export interface ProfileItemProps {
  id: string
  index: number
  // A card is dragged only among the cards of its own part of the list.
  group: 'pinned' | 'rest'
  selected: boolean
  activating: boolean
  itemData: IProfileItem
  mutateProfiles: () => Promise<void>
  // The handlers name their card, so the page can pass the same ones to every
  // card and a page render leaves the memoised cards alone.
  onSelect: (uid: string, force: boolean) => void
  onModules: (uid: string) => void
  onRuntime: () => void
  onEdit: (item: IProfileItem) => void
  onSave?: (uid: string, prev?: string, curr?: string) => void
  onDelete: (uid: string) => void
  batchMode?: boolean
  isSelected?: boolean
  onSelectionChange?: (uid: string) => void
  timerUpdateRevision: number
  completedUpdateRevision: number
}

type UpdateMode = 'configured' | 'direct'

const traffic = (bytes: number) => parseTraffic(bytes).join(' ')

function subscriptionHost(value?: string | null) {
  try {
    return value ? new URL(value).host : ''
  } catch {
    return ''
  }
}

const fullTime = (seconds?: number | null) =>
  seconds && seconds > 0
    ? dayjs(seconds * 1000).format('YYYY-MM-DD HH:mm')
    : undefined

/** Re-renders this card only, so relative times stay fresh without touching the list. */
function useNow(period: number) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), period)
    return () => window.clearInterval(timer)
  }, [period])
  return now
}

const ProfileItemBase = (props: ProfileItemProps) => {
  const {
    id,
    index,
    group,
    selected,
    activating,
    itemData,
    mutateProfiles,
    onSelect,
    onEdit,
    onModules,
    onRuntime,
    onSave,
    onDelete,
    batchMode,
    isSelected,
    onSelectionChange,
    timerUpdateRevision,
    completedUpdateRevision,
  } = props

  const cardRef = useRef<HTMLElement | null>(null)
  const handleRef = useRef<HTMLButtonElement | null>(null)
  // Without a handle dnd-kit makes the whole card a draggable button (role,
  // tabindex, aria-*), so the card joins ordering only in batch mode, where
  // the handle is shown. A ref, not state: dnd-kit reads it after the card's
  // own refs are set, and mounting no longer renders every card twice.
  useSortable({
    id,
    index,
    group,
    type: group,
    accept: group,
    element: batchMode ? cardRef : null,
    handle: handleRef,
  })

  const { t } = useTranslation()
  const { verge } = useVerge()
  const simple = useSimpleMode()
  const advanced = useServerAdvanced()
  const [fingerprintOpen, setFingerprintOpen] = useState(false)
  // The dialog mounts on its first use and then stays for its closing fade.
  const [fingerprintUsed, setFingerprintUsed] = useState(false)
  if (fingerprintOpen && !fingerprintUsed) setFingerprintUsed(true)
  const now = useNow(30_000)
  const [menu, setMenu] = useState<OrbitaMenuAnchor | null>(null)
  const [failure, setFailure] = useState('')
  const loading = useProfileLoadingCache().has(id)
  const setProfileLoading = useSetProfileLoading()
  const { option, updated, extra } = itemData
  const uid = id
  const remote = itemData.type === 'remote'
  const provider = remote ? itemData.provider : null
  const hero = selected && !batchMode
  const pinned = !!itemData.pinned
  const name = safeProfileText(itemData.name || id)
  const fileName = itemData.file?.split(/[\\/]/).pop() ?? ''
  const source = remote
    ? subscriptionHost(itemData.url)
    : t('profiles.components.orbitaCard.fileSource', { name: fileName })
  const unknown = t('profiles.components.orbitaCard.unknown')
  const availableUrl = remote && !!itemData.url
  // The last update fell back to a direct request: the «VPN first» route says so on the card.
  const pastVpn = remote && itemData.updated_direct === true

  const routing = useRoutingModules(hero ? id : null)
  const inventory = routing.data?.inventoryError
    ? undefined
    : routing.data?.inventory
  const servers =
    inventory?.complete === true
      ? inventory.targets.filter((target) => target.kind !== 'group').length
      : undefined

  const autoEnabled =
    verge !== undefined &&
    verge.abysse_subscription_auto_update !== false &&
    option?.allow_auto_update !== false
  const scheduleEnabled = remote && hero && autoEnabled
  const [schedule, setSchedule] = useState<number | null | undefined>(undefined)
  useEffect(() => {
    if (!scheduleEnabled) return
    let current = true
    void getNextUpdateTime(id).then(
      (time) => {
        if (current) setSchedule(time)
      },
      () => {
        if (current) setSchedule(undefined)
      },
    )
    return () => {
      current = false
    }
  }, [
    id,
    scheduleEnabled,
    updated,
    option?.update_interval,
    timerUpdateRevision,
    completedUpdateRevision,
    verge?.abysse_subscription_interval_hours,
    verge?.abysse_subscription_interval_minutes,
  ])

  const used = extra ? extra.upload + extra.download : null
  const total = extra?.total ?? 0
  const expiresAt = (extra?.expire ?? 0) * 1000
  const expired = expiresAt > 0 && expiresAt <= now

  // The clock ticks every 30 s, so an update that has just landed can be newer than it.
  function relative(seconds?: number | null) {
    return seconds && seconds > 0
      ? dayjs(Math.min(seconds * 1000, now)).from(now)
      : unknown
  }

  function duration(ms: number) {
    const minutes = Math.max(1, Math.round(ms / 60_000))
    const hours = Math.floor(minutes / 60)
    const rest = minutes % 60
    return hours && rest
      ? t('profiles.components.orbitaCard.hoursMinutes', {
          hours,
          minutes: rest,
        })
      : hours
        ? t('profiles.components.orbitaCard.hours', { hours })
        : t('profiles.components.orbitaCard.minutes', { minutes })
  }

  function autoUpdateText() {
    if (!remote) return t('profiles.components.orbitaCard.autoLocal')
    if (!verge) return unknown
    if (verge.abysse_subscription_auto_update === false)
      return t('profiles.components.orbitaCard.autoOffSettings')
    if (option?.allow_auto_update === false)
      return t('profiles.components.orbitaCard.autoOffProfile')
    const global = getSubscriptionInterval(verge)
    const interval = global > 0 ? global : (option?.update_interval ?? 0)
    const every =
      interval <= 0
        ? ''
        : interval % 60
          ? t('profiles.components.orbitaCard.everyMinutes', {
              minutes: interval,
            })
          : t('profiles.components.orbitaCard.everyHours', {
              hours: interval / 60,
            })
    if (schedule === null) return t('profiles.components.orbitaCard.autoNone')
    if (schedule === undefined) return every || unknown
    const left = schedule * 1000 - now
    if (!every)
      return left > 0
        ? t('profiles.components.orbitaCard.nextTime', {
            time: duration(left),
          })
        : t('profiles.components.profileItem.status.lastUpdateFailed')
    return `${every} · ${
      left > 0
        ? t('profiles.components.orbitaCard.inTime', { time: duration(left) })
        : t('profiles.components.orbitaCard.missed')
    }`
  }

  const route = getSubscriptionRoute(verge)

  function hwidText() {
    if (!verge) return unknown
    return verge.abysse_hwid !== false &&
      itemData.url?.toLowerCase().startsWith('https://')
      ? t('profiles.components.orbitaCard.hwidSent')
      : t('profiles.components.orbitaCard.hwidWithheld')
  }

  const [fileOpen, setFileOpen] = useState(false)
  const [rulesOpen, setRulesOpen] = useState(false)
  const [proxiesOpen, setProxiesOpen] = useState(false)
  const [groupsOpen, setGroupsOpen] = useState(false)
  const [mergeOpen, setMergeOpen] = useState(false)
  const [scriptOpen, setScriptOpen] = useState(false)
  const [confirmOpen, setConfirmOpen] = useState(false)
  // The confirmation mounts on its first use and then stays for its closing fade.
  const [confirmUsed, setConfirmUsed] = useState(false)
  if (confirmOpen && !confirmUsed) setConfirmUsed(true)
  const saveChange = useCallback(
    (prev?: string, curr?: string) => onSave?.(id, prev, curr),
    [onSave, id],
  )
  const [qrOpen, setQrOpen] = useState(false)

  const loadProfileDocument = useCallback(() => readProfileFile(uid), [uid])
  const loadMergeDocument = useCallback(
    () => readProfileFile(option?.merge ?? ''),
    [option?.merge],
  )
  const loadScriptDocument = useCallback(
    () => readProfileFile(option?.script ?? ''),
    [option?.script],
  )
  const profileDocument = useEditorDocument({
    open: fileOpen,
    load: loadProfileDocument,
  })
  const mergeDocument = useEditorDocument({
    open: mergeOpen,
    load: loadMergeDocument,
  })
  const scriptDocument = useEditorDocument({
    open: scriptOpen,
    load: loadScriptDocument,
  })

  // 'direct' is the single request past the VPN that the «VPN only» route
  // offers; it never changes the stored settings.
  const onUpdate = useLockFn(async (mode: UpdateMode) => {
    if (!availableUrl || loading) return
    setProfileLoading([uid], true)
    setFailure('')
    try {
      await mutate(() => updateProfile(uid, undefined, mode === 'direct'), {
        id: `update-profile:${uid}`,
        errorNotice: false,
      })
      await mutateProfiles()
      showNotice.success(
        'profiles.page.feedback.notifications.profileUpdated',
        { name },
      )
    } catch (error) {
      if (isSubscriptionProxyError(error)) {
        const key =
          subscriptionErrorKey(error) ??
          'settings.subscriptionUpdates.proxyFailed'
        setFailure(t(key))
        showProfileProxyFailure(
          uid,
          name,
          async () => {
            setFailure('')
            await mutateProfiles()
          },
          key,
        )
      } else {
        const safe = profileFailure(error)
        const key = subscriptionErrorKey(safe)
        const detail = typeof safe === 'string' ? safe : safe.detail
        setFailure(
          key
            ? t(key)
            : detail || t('profiles.page.feedback.errors.updateFailed'),
        )
        if (key) showNotice.error(key)
        else showNotice.error('profiles.page.feedback.errors.updateFailed', safe)
      }
    } finally {
      setProfileLoading([uid], false)
    }
  })

  const copySubscription = useLockFn(async () => {
    if (!itemData.url) return
    try {
      await writeText(itemData.url)
      showNotice.success('profiles.components.orbitaCard.copied')
    } catch {
      showNotice.error('profiles.components.orbitaCard.copyFailed')
    }
  })

  const onOpenFile = useLockFn(async () => {
    try {
      await mutate(() => viewProfile(uid), {
        id: 'view-profile',
        errorNotice: false,
      })
    } catch (error) {
      showNotice.error(profileFailure(error))
    }
  })

  const onPin = useLockFn(async () => {
    try {
      await mutate(() => patchProfile(uid, { pinned: !pinned }), {
        id: `patch-profile:${uid}`,
        errorNotice: false,
      })
      await mutateProfiles()
    } catch (error) {
      showNotice.error(profileFailure(error))
    }
  })

  const onOpenHome = () => {
    if (!itemData.home) return
    void openExternalUrl(itemData.home).catch((error) =>
      showNotice.error(profileFailure(error)),
    )
  }

  const onOpenSupport = () => {
    if (!provider?.support_url) return
    void openExternalUrl(provider.support_url).catch((error) =>
      showNotice.error(profileFailure(error)),
    )
  }

  function openMenu(event: MouseEvent<HTMLElement>) {
    const target = event.currentTarget
    setMenu((current) =>
      current?.element === target ? null : { element: target },
    )
  }

  function requestDelete() {
    if (batchMode) onSelectionChange?.(id)
    else setConfirmOpen(true)
  }

  const handleSaveProfileDocument = useLockFn(async () => {
    const currentValue = profileDocument.value
    const result = await mutate(() => saveProfileFile(uid, currentValue), {
      id: `save-profile-file:${uid}`,
      errorNotice: false,
    })
    if (!(result.ok && result.value === true)) {
      await profileDocument.reload()
      return
    }
    saveChange(profileDocument.savedValue, currentValue)
    profileDocument.markSaved(currentValue)
  })

  const handleSaveMergeDocument = useLockFn(async () => {
    const mergeUid = option?.merge ?? ''
    const currentValue = mergeDocument.value
    const result = await mutate(() => saveProfileFile(mergeUid, currentValue), {
      id: `save-profile-file:${mergeUid}`,
      errorNotice: false,
    })
    if (!(result.ok && result.value === true)) {
      await mergeDocument.reload()
      return
    }
    saveChange(mergeDocument.savedValue, currentValue)
    mergeDocument.markSaved(currentValue)
  })

  const handleSaveScriptDocument = useLockFn(async () => {
    const scriptUid = option?.script ?? ''
    const currentValue = scriptDocument.value
    const result = await mutate(
      () => saveProfileFile(scriptUid, currentValue),
      {
        id: `save-profile-file:${scriptUid}`,
        errorNotice: false,
      },
    )
    if (!(result.ok && result.value === true)) {
      await scriptDocument.reload()
      return
    }
    saveChange(scriptDocument.savedValue, currentValue)
    scriptDocument.markSaved(currentValue)
  })

  // The other routes already go without the VPN when they need to.
  const directEntry: OrbitaMenuEntry = availableUrl &&
    route?.value === 'vpn_only' && {
      id: 'direct-once',
      icon: 'direct',
      label: t('settings.subscriptionUpdates.directOnce'),
      note: t('profiles.components.orbitaCard.directNote'),
      title: t('settings.subscriptionUpdates.directWarning'),
      disabled: loading,
      run: () => void onUpdate('direct'),
    }
  const moreEntries = (): OrbitaMenuEntry[] => [
    {
      id: 'pin',
      icon: 'pin',
      label: t(
        pinned
          ? 'profiles.components.orbitaCard.unpin'
          : 'profiles.components.orbitaCard.pin',
      ),
      note: pinned ? undefined : t('profiles.components.orbitaCard.pinNote'),
      run: () => void onPin(),
    },
    !hero && {
      id: 'edit-info',
      icon: 'edit',
      label: t('profiles.components.orbitaCard.edit'),
      run: () => onEdit(itemData),
    },
    !hero &&
      availableUrl && {
        id: 'copy',
        icon: 'copy',
        label: t('profiles.components.orbitaCard.copyLink'),
        run: () => void copySubscription(),
      },
    directEntry,
    '-',
    {
      id: 'modules',
      icon: 'modules',
      label: t('profiles.components.orbitaCard.modules'),
      note: t('profiles.components.orbitaCard.modulesNote'),
      run: () => onModules(id),
    },
    availableUrl && {
      id: 'qr',
      icon: 'qr',
      label: t('profiles.components.orbitaCard.qr'),
      note: t('profiles.components.orbitaCard.qrNote'),
      run: () => setQrOpen(true),
    },
    remote &&
      !!itemData.home && {
        id: 'home',
        icon: 'external',
        label: t('profiles.components.orbitaCard.home'),
        run: onOpenHome,
      },
    !!provider?.support_url && {
      id: 'support',
      icon: 'external',
      label: t('profiles.components.orbitaCard.support'),
      run: onOpenSupport,
    },
    '-',
    {
      id: 'rules',
      icon: 'sort',
      label: t('profiles.components.orbitaCard.rules'),
      disabled: !option?.rules,
      run: () => setRulesOpen(true),
    },
    !simple && {
      id: 'proxies',
      icon: 'globe',
      label: t('profiles.components.orbitaCard.proxies'),
      disabled: !option?.proxies,
      run: () => setProxiesOpen(true),
    },
    !simple && {
      id: 'groups',
      icon: 'grid',
      label: t('profiles.components.orbitaCard.groups'),
      disabled: !option?.groups,
      run: () => setGroupsOpen(true),
    },
    !simple && {
      id: 'merge',
      icon: 'file',
      label: t('profiles.components.orbitaCard.merge'),
      disabled: !option?.merge,
      run: () => setMergeOpen(true),
    },
    !simple && {
      id: 'script',
      icon: 'file',
      label: t('profiles.components.orbitaCard.script'),
      disabled: !option?.script,
      run: () => setScriptOpen(true),
    },
    advanced && {
      id: 'fingerprint',
      icon: 'shield',
      label: t('profiles.components.orbitaCard.fingerprint'),
      note: t('profiles.components.orbitaCard.fingerprintNote'),
      run: () => setFingerprintOpen(true),
    },
    '-',
    {
      id: 'edit-file',
      icon: 'edit',
      label: t('profiles.components.orbitaCard.editFile'),
      run: () => setFileOpen(true),
    },
    {
      id: 'open-file',
      icon: 'folder',
      label: t('profiles.components.orbitaCard.openFile'),
      run: () => void onOpenFile(),
    },
    selected && {
      id: 'runtime',
      icon: 'file',
      label: t('profiles.components.orbitaCard.runtime'),
      run: onRuntime,
    },
    selected && {
      id: 'reactivate',
      icon: 'refresh',
      label: t('profiles.components.orbitaCard.reactivate'),
      note: t('profiles.components.orbitaCard.reactivateNote'),
      disabled: activating,
      run: () => onSelect(id, true),
    },
    '-',
    {
      id: 'delete',
      icon: 'trash',
      label: t('profiles.components.orbitaCard.delete'),
      danger: true,
      disabled: activating || loading,
      run: requestDelete,
    },
  ]

  const chips = (
    <>
      {pinned && (
        <span
          className="chip chip-pin"
          role="img"
          aria-label={t('profiles.components.orbitaCard.pinned')}
          title={t('profiles.components.orbitaCard.pinned')}
        >
          <OrbitaIcon name="pin" />
        </span>
      )}
      {selected && (
        <span className="chip chip-ok">{t('profiles.components.orbitaCard.active')}</span>
      )}
      {itemData.fingerprint && (
        <span
          className="chip chip-fp"
          title={t('profiles.components.orbitaCard.fingerprintChip', {
            name: fingerprintName(t, itemData.fingerprint),
          })}
        >
          {fingerprintName(t, itemData.fingerprint)}
        </span>
      )}
      {!remote && <span className="chip chip-file">{t('profiles.components.orbitaCard.file')}</span>}
      {expired && <span className="chip chip-bad">{t('profiles.components.orbitaCard.expired')}</span>}
    </>
  )
  const moreButton = (
    <button
      type="button"
      className="icon-btn"
      data-action="more"
      aria-label={t('profiles.components.orbitaCard.moreFor', { name })}
      aria-haspopup="menu"
      aria-expanded={!!menu}
      title={t('profiles.components.orbitaCard.more')}
      onClick={openMenu}
    >
      <OrbitaIcon name="more" />
    </button>
  )
  const spin = loading ? 'is-spinning' : undefined

  return (
    <article
      ref={cardRef}
      aria-label={name}
      data-profile-uid={id}
      data-active={selected}
      data-batch={!!batchMode}
      aria-busy={activating || loading}
      className={
        hero
          ? 'sub-hero glass'
          : `sub-row${batchMode && isSelected ? ' is-picked' : ''}`
      }
      onContextMenu={(event) => {
        if (
          event.target instanceof Element &&
          event.target.closest('[role=dialog], [role=menu], input, textarea')
        )
          return
        event.preventDefault()
        setMenu({
          element: event.currentTarget,
          position: { top: event.clientY, left: event.clientX },
        })
      }}
    >
      {hero ? (
        <>
          <div className="sub-identity">
            <div className="sub-title">
              <h3>{name}</h3>
              {chips}
            </div>
            <div className="sub-url">{source}</div>
            {itemData.desc && (
              <div className="sub-desc">{safeProfileText(itemData.desc)}</div>
            )}
          </div>
          <div className="sub-actions">
            {remote ? (
              <button
                type="button"
                className="btn btn-ok btn-sm"
                data-action="update"
                disabled={loading || !availableUrl}
                onClick={() => void onUpdate('configured')}
              >
                <OrbitaIcon name="refresh" className={spin} />
                {t('profiles.components.orbitaCard.update')}
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                data-action="reload"
                disabled={activating}
                onClick={() => onSelect(id, true)}
              >
                <OrbitaIcon
                  name="refresh"
                  className={activating ? 'is-spinning' : undefined}
                />
                {t('profiles.components.orbitaCard.reload')}
              </button>
            )}
            {provider?.support_url && (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                data-action="support"
                title={provider.support_url}
                onClick={onOpenSupport}
              >
                <OrbitaIcon name="external" />
                {t('profiles.components.orbitaCard.support')}
              </button>
            )}
            {availableUrl && (
              <button
                type="button"
                className="icon-btn"
                data-action="copy"
                aria-label={t('profiles.components.orbitaCard.copyLink')}
                title={t('profiles.components.orbitaCard.copyLink')}
                onClick={() => void copySubscription()}
              >
                <OrbitaIcon name="copy" />
              </button>
            )}
            <button
              type="button"
              className="icon-btn"
              data-action="edit"
              aria-label={t('profiles.components.orbitaCard.editFor', { name })}
              title={t('profiles.components.orbitaCard.edit')}
              onClick={() => onEdit(itemData)}
            >
              <OrbitaIcon name="edit" />
            </button>
            {moreButton}
          </div>
          {remote && used !== null && (
            <div className="sub-meter">
              <div className="sub-meter-row">
                <strong>
                  {parseTraffic(used)[0]}
                  <small>
                    {parseTraffic(used)[1]}
                    {total > 0 &&
                      ` ${t('profiles.components.orbitaCard.of', {
                        total: traffic(total),
                      })}`}
                  </small>
                </strong>
                <span>
                  {total > 0
                    ? t('profiles.components.orbitaCard.remaining', {
                        amount: traffic(Math.max(0, total - used)),
                      })
                    : t('profiles.components.orbitaCard.noLimit')}
                </span>
              </div>
              {total > 0 && (
                <div
                  className="quota-track"
                  role="progressbar"
                  aria-label={t('shared.labels.usedTotal')}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(Math.min(1, used / total) * 100)}
                >
                  <span
                    style={
                      { '--v': Math.min(1, used / total) } as CSSProperties
                    }
                  />
                </div>
              )}
            </div>
          )}
          {!remote && (
            <p className="sub-note">{t('profiles.components.orbitaCard.localNote')}</p>
          )}
          {pastVpn && (
            <p className="sub-note" data-past-vpn>
              {t('profiles.components.orbitaCard.updatedPastVpn')}
            </p>
          )}
          {provider?.announce && (
            <p
              className="sub-note"
              data-announce
              style={{ whiteSpace: 'pre-line', overflowWrap: 'anywhere' }}
            >
              {safeProfileText(provider.announce)}
            </p>
          )}
          <dl className="sub-facts">
            <div className="fact">
              <dt>{t('profiles.components.orbitaCard.servers')}</dt>
              <dd>{servers ?? unknown}</dd>
            </div>
            {remote && (
              <div className="fact">
                <dt>{t('profiles.components.orbitaCard.expires')}</dt>
                <dd>
                  {expiresAt > 0
                    ? dayjs(expiresAt).format('D MMMM YYYY')
                    : t('profiles.components.orbitaCard.notProvided')}
                </dd>
              </div>
            )}
            <div className="fact">
              <dt>{t('profiles.components.orbitaCard.updated')}</dt>
              <dd title={fullTime(updated)}>{relative(updated)}</dd>
            </div>
            <div className="fact">
              <dt>{t('profiles.components.orbitaCard.autoUpdate')}</dt>
              <dd title={schedule ? fullTime(schedule) : undefined}>
                {autoUpdateText()}
              </dd>
            </div>
            {remote && (
              <>
                <div className="fact">
                  <dt>{t('profiles.components.orbitaCard.updateRoute')}</dt>
                  <dd>{route ? t(route.label) : unknown}</dd>
                </div>
                <div className="fact">
                  <dt>HWID</dt>
                  <dd>{hwidText()}</dd>
                </div>
              </>
            )}
          </dl>
        </>
      ) : (
        <>
          {batchMode && (
            <span className="sub-pick">
              <input
                type="checkbox"
                data-action="select-batch"
                aria-label={t('profiles.components.orbitaCard.select', { name })}
                checked={!!isSelected}
                onChange={() => onSelectionChange?.(id)}
              />
              <button
                type="button"
                className="icon-btn sub-grip"
                ref={handleRef}
                aria-label={t('profiles.components.orbitaCard.order', { name })}
                title={t('profiles.components.orbitaCard.order', { name })}
              >
                <OrbitaIcon name="grip" />
              </button>
            </span>
          )}
          <span className="sub-row-icon">
            <OrbitaIcon
              name={expired ? 'alert' : remote ? 'layers' : 'file'}
            />
          </span>
          <div className="sub-row-main">
            <strong>
              <span className="sub-row-name">{name}</span>
              {chips}
            </strong>
            <small title={fullTime(updated)}>
              {source
                ? t('profiles.components.orbitaCard.rowSource', { source, ago: relative(updated) })
                : t('profiles.components.orbitaCard.rowUpdated', { ago: relative(updated) })}
              {pastVpn && (
                <>
                  {' · '}
                  <span data-past-vpn>
                    {t('profiles.components.orbitaCard.rowPastVpn')}
                  </span>
                </>
              )}
            </small>
            {itemData.desc && (
              <small className="sub-desc">
                {safeProfileText(itemData.desc)}
              </small>
            )}
          </div>
          {remote && used !== null && (
            <div className="sub-row-meter">
              <small>
                {total > 0
                  ? t('profiles.components.orbitaCard.usedOf', {
                      used: traffic(used),
                      total: traffic(total),
                    })
                  : t('profiles.components.orbitaCard.usedNoLimit', { used: traffic(used) })}
              </small>
              {total > 0 && (
                <div className="quota-track" aria-hidden="true">
                  <span
                    style={
                      { '--v': Math.min(1, used / total) } as CSSProperties
                    }
                  />
                </div>
              )}
            </div>
          )}
          <div className="sub-row-actions">
            {!batchMode && (
              <button
                type="button"
                className="btn btn-ok btn-sm"
                data-action="use"
                disabled={activating}
                onClick={() => onSelect(id, false)}
              >
                {t(activating ? 'profiles.components.orbitaCard.switching' : 'profiles.components.orbitaCard.use')}
              </button>
            )}
            {remote && (
              <button
                type="button"
                className="icon-btn"
                data-action="update"
                aria-label={t('profiles.components.orbitaCard.updateFor', { name })}
                title={t('profiles.components.orbitaCard.update')}
                disabled={loading || !availableUrl}
                onClick={() => void onUpdate('configured')}
              >
                <OrbitaIcon name="refresh" className={spin} />
              </button>
            )}
            {moreButton}
          </div>
        </>
      )}
      {failure && (
        <p role="alert" className="sub-error">
          <OrbitaIcon name="alert" />
          <span>{failure}</span>
        </p>
      )}
      <OrbitaMenu
        anchor={menu}
        label={t('profiles.components.orbitaCard.moreFor', { name })}
        entries={moreEntries}
        onClose={() => setMenu(null)}
      />
      {fileOpen && (
        <EditorViewer
          open={true}
          value={profileDocument.value}
          language="yaml"
          path={`profile:${uid}.yaml`}
          loading={profileDocument.loading}
          dirty={profileDocument.dirty}
          onChange={profileDocument.setValue}
          onSave={handleSaveProfileDocument}
          onClose={() => setFileOpen(false)}
        />
      )}
      {rulesOpen && (
        <RulesEditorViewer
          groupsUid={option?.groups ?? ''}
          mergeUid={option?.merge ?? ''}
          profileUid={uid}
          property={option?.rules ?? ''}
          open={true}
          onSave={saveChange}
          onClose={() => setRulesOpen(false)}
        />
      )}
      {proxiesOpen && (
        <ProxiesEditorViewer
          profileUid={uid}
          property={option?.proxies ?? ''}
          open={true}
          onSave={saveChange}
          onClose={() => setProxiesOpen(false)}
        />
      )}
      {groupsOpen && (
        <GroupsEditorViewer
          mergeUid={option?.merge ?? ''}
          proxiesUid={option?.proxies ?? ''}
          profileUid={uid}
          property={option?.groups ?? ''}
          open={true}
          onSave={saveChange}
          onClose={() => setGroupsOpen(false)}
        />
      )}
      {mergeOpen && (
        <EditorViewer
          open={true}
          title={t('profiles.components.menu.extendConfig')}
          description={<EnhanceHint stage="profileMerge" />}
          value={mergeDocument.value}
          language="yaml"
          path={`merge:${option?.merge ?? ''}.yaml`}
          loading={mergeDocument.loading}
          dirty={mergeDocument.dirty}
          onChange={mergeDocument.setValue}
          onSave={handleSaveMergeDocument}
          onClose={() => setMergeOpen(false)}
        />
      )}
      {scriptOpen && (
        <EditorViewer
          open={true}
          title={t('profiles.components.menu.extendScript')}
          description={<EnhanceHint stage="profileScript" />}
          value={scriptDocument.value}
          language="javascript"
          path={`script:${option?.script ?? ''}.js`}
          loading={scriptDocument.loading}
          dirty={scriptDocument.dirty}
          onChange={scriptDocument.setValue}
          onSave={handleSaveScriptDocument}
          onClose={() => setScriptOpen(false)}
        />
      )}
      {confirmUsed && (
        <BaseDialog
          className="abysse-profile-dialog abysse-profile-confirm-dialog"
          title={t('profiles.modals.confirmDelete.title')}
          open={confirmOpen}
          okBtn={t('shared.actions.confirm')}
          cancelBtn={t('shared.actions.cancel')}
          contentSx={{ userSelect: 'text' }}
          onCancel={() => setConfirmOpen(false)}
          onClose={() => setConfirmOpen(false)}
          onOk={() => {
            onDelete(id)
            setConfirmOpen(false)
          }}
        >
          <Typography
            variant="body2"
            sx={{ fontSize: 14, wordBreak: 'break-word' }}
          >
            {t('profiles.components.orbitaCard.deleteMessage', { name })}
          </Typography>
        </BaseDialog>
      )}
      {fingerprintUsed && (
        <FingerprintDialog
          open={fingerprintOpen}
          item={itemData}
          onClose={() => setFingerprintOpen(false)}
        />
      )}
      {qrOpen && itemData.url && (
        <QrViewer
          open={true}
          value={`${itemData.url}${itemData.url.includes('?') ? '&' : '?'}name=${encodeURIComponent(name)}`}
          onClose={() => setQrOpen(false)}
        />
      )}
    </article>
  )
}

export const ProfileItem = memo(ProfileItemBase)
