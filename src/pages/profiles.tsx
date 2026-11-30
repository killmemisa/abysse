import {
  DragDropProvider,
  KeyboardSensor,
  PointerSensor,
  type DragEndEvent,
} from '@dnd-kit/react'
import { isSortable } from '@dnd-kit/react/sortable'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { readText } from '@tauri-apps/plugin-clipboard-manager'
import { readTextFile } from '@tauri-apps/plugin-fs'
import { useLockFn } from 'ahooks'
import { throttle } from 'lodash-es'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation, useNavigate } from 'react-router'
import { closeAllConnections } from 'tauri-plugin-mihomo-api'

import { useAppearance } from '@/components/abysse/appearance'
import { BaseDialog, type DialogRef } from '@/components/base'
import { OrbitaIcon } from '@/components/profile/orbita-icon'
import {
  OrbitaMenu,
  type OrbitaMenuAnchor,
  type OrbitaMenuEntry,
} from '@/components/profile/orbita-menu'
import {
  profileFailure,
  safeProfileText,
} from '@/components/profile/profile-feedback'
import { ProfileItem } from '@/components/profile/profile-item'
import { ProfileMore } from '@/components/profile/profile-more'
import {
  ProfileViewer,
  type ProfileViewerRef,
} from '@/components/profile/profile-viewer'
import { ConfigViewer } from '@/components/setting/mods/config-viewer'
import { useProfiles } from '@/hooks/use-profiles'
import { useSimpleMode } from '@/hooks/use-simple-mode'
import {
  createProfile,
  deleteProfile,
  enhanceProfiles,
  getRuntimeLogs,
  importProfile,
  reorderProfile,
  updateProfile,
} from '@/services/cmds'
import { mutate } from '@/services/mutate'
import {
  errorDetail,
  subscriptionErrorKey,
  showNotice,
} from '@/services/notice-service'
import { revalidateQuery, useQuery } from '@/services/query-client'
import {
  isSubscriptionProxyError,
  showProfileProxyFailure,
  showSubscriptionProxyFailure,
} from '@/services/subscription-proxy'
import {
  useProfileLoadingCache,
  useProfileUpdates,
  useSetProfileLoading,
} from '@/store/app-store-context'
import { debugLog } from '@/utils/debug'
import { isValidUrl } from '@/utils/network'

import { useModuleDrafts } from './_layout/module-draft-context'

import '@/components/profile/profiles.css'

// 与 src-tauri/src/main.rs 的 worker_limit 上限(8)保持一致，避免前后端更新风暴不对齐
const PROFILE_UPDATE_WORKER_LIMIT = 8
const PROFILE_SWITCH_LOADING_DELAY = 400
const profilePointerSensor = PointerSensor.configure({
  activationConstraints: () => undefined,
})
const profileSensors = [profilePointerSensor, KeyboardSensor]

interface ProfileSwitchRequest {
  profile: string
  notifySuccess: boolean
  force: boolean
}

const debugProfileSwitch = (action: string, profile: string) => {
  const timestamp = new Date().toISOString().substring(11, 23)
  debugLog(
    `[Profile-Debug][${timestamp}] ${action}: ${safeProfileText(profile)}`,
  )
}

const ProfilePage = () => {
  const { t } = useTranslation()
  const simple = useSimpleMode()
  const location = useLocation()
  const navigate = useNavigate()
  const { uid: moduleProfile, select: selectModuleProfile } = useModuleDrafts()
  const appearance = useAppearance()
  const [importOpen, setImportOpen] = useState(false)
  const [toolsMenu, setToolsMenu] = useState<OrbitaMenuAnchor | null>(null)
  const [importInvalid, setImportInvalid] = useState(false)
  const [batchConfirm, setBatchConfirm] = useState(false)
  // Mounted on first use, then kept for its closing fade.
  const [batchConfirmUsed, setBatchConfirmUsed] = useState(false)
  if (batchConfirm && !batchConfirmUsed) setBatchConfirmUsed(true)
  const importInputRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (importOpen) importInputRef.current?.focus()
  }, [importOpen])
  const [url, setUrl] = useState('')
  const [profileDndRevision, setProfileDndRevision] = useState(0)
  const [activatings, setActivatings] = useState<string[]>([])
  const [switchTarget, setSwitchTarget] = useState<string | null>(null)
  const [visibleSwitchingProfile, setVisibleSwitchingProfile] = useState<
    string | null
  >(null)
  const [loading, setLoading] = useState(false)

  const [batchMode, setBatchMode] = useState(false)
  const [selectedProfiles, setSelectedProfiles] = useState<Set<string>>(
    () => new Set(),
  )

  // Profile 切换在前端串行执行；队列中只保留用户最后一次选择。
  const latestSwitchTargetRef = useRef<string | null>(null)
  const queuedSwitchRef = useRef<ProfileSwitchRequest | null>(null)
  const switchRunnerRef = useRef<Promise<void> | null>(null)
  const switchLoadingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  )
  const currentProfileRef = useRef<string | undefined>(undefined)
  const moduleProfileRef = useRef(moduleProfile)
  const profilePageMountedRef = useRef(true)
  const { current } = location.state || {}

  const {
    profiles = {},
    patchProfiles,
    mutateProfiles,
    error,
    isLoading: fetchingProfiles,
    isStale,
  } = useProfiles()

  useEffect(() => {
    currentProfileRef.current = profiles.current!
  }, [profiles])
  useEffect(() => {
    moduleProfileRef.current = moduleProfile
  }, [moduleProfile])

  useEffect(() => {
    const unlisten = getCurrentWindow().onDragDropEvent(async (event) => {
      if (event.payload.type !== 'drop') return
      const paths = event.payload.paths

      let imported = false
      for (const file of paths) {
        if (!/\.ya?ml$/i.test(file)) {
          showNotice.error('profiles.page.feedback.errors.onlyYaml')
          continue
        }
        const item = {
          type: 'local',
          name: file.split(/\/|\\/).pop() ?? 'New Profile',
          desc: '',
          url: '',
        } as IProfileItem
        try {
          const data = await readTextFile(file)
          await mutate(() => createProfile(item, data), {
            id: 'create-profile',
            errorNotice: false,
            revalidate: [['getProfiles']],
          })
          imported = true
        } catch (error) {
          showNotice.error(profileFailure(error))
        }
      }
      if (imported)
        await mutate(() => enhanceProfiles(), {
          id: 'enhance-profiles',
          errorNotice: false,
        }).catch((error: unknown) => showNotice.error(profileFailure(error)))
    })

    return () => {
      void unlisten.then((cleanup) => cleanup())
    }
  }, [])

  const onEmergencyRefresh = useLockFn(async () => {
    debugLog('[紧急刷新] 开始强制刷新所有数据')

    try {
      await Promise.all([revalidateQuery(['getRuntimeLogs']), mutateProfiles()])

      await new Promise((resolve) => setTimeout(resolve, 500))
      if (!(await onEnhance(false))) return

      showNotice.success(
        'profiles.page.feedback.notices.forceRefreshCompleted',
        2000,
      )
    } catch (error) {
      showNotice.error(
        'profiles.page.feedback.notices.emergencyRefreshFailed',
        { message: errorDetail(profileFailure(error)) },
        4000,
      )
    }
  })

  const { data: chainLogs = {}, refetch: refetchLogs } = useQuery({
    queryKey: ['getRuntimeLogs'],
    queryFn: getRuntimeLogs,
  })
  const refetchLogsRef = useRef(refetchLogs)
  refetchLogsRef.current = refetchLogs
  const mutateLogs = useCallback(() => refetchLogsRef.current(), [])

  const viewerRef = useRef<ProfileViewerRef>(null)
  const configRef = useRef<DialogRef>(null)

  const profileItems = useMemo(() => {
    const items = profiles.items || []

    const type1 = ['local', 'remote']

    const listed = items.filter((i) => i?.type && type1.includes(i.type))
    // Pinned first even in a file that an earlier version has reordered.
    return [
      ...listed.filter((i) => i.pinned),
      ...listed.filter((i) => !i.pinned),
    ]
  }, [profiles])

  const currentActivatings = () => {
    return [...new Set([profiles.current ?? ''])].filter(Boolean)
  }

  const onImport = async () => {
    const source = url.trim()
    if (!source || loading) return
    if (!isValidUrl(source)) {
      setImportInvalid(true)
      showNotice.error('profiles.page.feedback.errors.invalidUrl')
      return
    }
    setLoading(true)

    const prevCurrent = profiles.current

    const handleImportSuccess = async (noticeKey: string) => {
      showNotice.success(noticeKey)
      if (importInputRef.current?.value.trim() === source) {
        setUrl('')
        setImportOpen(false)
      }
      try {
        await mutateProfiles()
        // The backend selects the first imported profile automatically.
        if (!prevCurrent) await onEnhance(false)
      } catch {
        showNotice.warning('profiles.page.feedback.notifications.importNeedsRefresh')
      }
    }
    try {
      await mutate(() => importProfile(source), {
        id: 'import-profile',
        errorNotice: false,
      })
      await handleImportSuccess('shared.feedback.notifications.importSuccess')
    } catch (initialErr) {
      if (isSubscriptionProxyError(initialErr)) {
        const failedUrl = source
        showSubscriptionProxyFailure(
          'import',
          async () => {
            await mutate(() => importProfile(failedUrl, undefined, true), {
              id: 'import-profile',
              errorNotice: false,
            })
            await handleImportSuccess(
              'shared.feedback.notifications.importSuccess',
            )
          },
          undefined,
          subscriptionErrorKey(initialErr),
        )
        return
      }
      const initialDetail = errorDetail(initialErr)
      if (
        subscriptionErrorKey(initialErr) ||
        initialDetail.toLowerCase().includes('legacy tls')
      ) {
        showNotice.error(profileFailure(initialErr))
        return
      }
      showNotice.error(
        'profiles.page.feedback.notifications.importFail',
        profileFailure(initialErr),
      )
    } finally {
      setLoading(false)
    }
  }

  const onDragEnd = async (event: DragEndEvent) => {
    const { operation, canceled } = event
    const { source, target } = operation
    if (canceled || !target || !isSortable(source)) return

    const { index: newIndex, initialIndex: oldIndex, group } = source.sortable
    const part = profileItems.filter(
      (item) => !!item.pinned === (group === 'pinned'),
    )
    if (
      oldIndex < 0 ||
      newIndex < 0 ||
      oldIndex >= part.length ||
      newIndex >= part.length ||
      oldIndex === newIndex
    ) {
      return
    }

    const activeId = part[oldIndex]?.uid
    const overId = part[newIndex]?.uid
    if (activeId == null || overId == null || activeId === overId) return

    try {
      await mutate(() => reorderProfile(activeId, overId), {
        id: 'reorder-profile',
        errorNotice: false,
      })
      mutateProfiles()
    } catch (error) {
      setProfileDndRevision((revision) => revision + 1)
      showNotice.error(profileFailure(error))
    }
  }

  const executeProfileSwitch = useCallback(
    async ({ profile, notifySuccess, force }: ProfileSwitchRequest) => {
      if (!force && currentProfileRef.current === profile) {
        debugProfileSwitch('ALREADY_CURRENT_IGNORED', profile)
        return
      }

      debugProfileSwitch('SWITCH_START', profile)
      const previous = currentProfileRef.current

      try {
        const outcome = await patchProfiles({ current: profile })
        if (outcome.status === 'busy') {
          debugProfileSwitch('SWITCH_BUSY', profile)
          showNotice.info(
            'profiles.page.feedback.notifications.switchBusy',
            2000,
          )
          return
        }

        if (outcome.status === 'valid') {
          currentProfileRef.current = profile
          if (profilePageMountedRef.current && (moduleProfileRef.current === null || moduleProfileRef.current === previous)) {
            moduleProfileRef.current = profile
            selectModuleProfile(profile)
          }
          void mutateLogs().catch(() => {})
          void mutate(() => closeAllConnections(), {
            id: 'close-all-connections',
            errorNotice: false,
          }).catch(() => {})

          if (
            notifySuccess &&
            latestSwitchTargetRef.current === profile &&
            queuedSwitchRef.current === null
          ) {
            showNotice.success(
              force
                ? 'profiles.page.feedback.notifications.profileReactivated'
                : 'profiles.page.feedback.notifications.profileSwitched',
            )
          }
          debugProfileSwitch('SWITCH_SUCCESS', profile)
        } else if (latestSwitchTargetRef.current === profile) {
          debugProfileSwitch('SWITCH_REJECTED', profile)
          if (outcome.status === 'invalid') {
            showNotice.error(
              'profiles.page.feedback.errors.switchFailed',
              safeProfileText(outcome.message),
            )
          } else {
            showNotice.info('profiles.page.feedback.errors.switchFailed')
          }
        }
      } catch (err) {
        if (latestSwitchTargetRef.current === profile)
          showNotice.error(profileFailure(err), 4000)
      } finally {
        debugProfileSwitch('SWITCH_END', profile)
      }
    },
    [mutateLogs, patchProfiles, selectModuleProfile],
  )

  const runProfileSwitchQueue = useCallback(async () => {
    while (profilePageMountedRef.current && queuedSwitchRef.current) {
      const request = queuedSwitchRef.current
      queuedSwitchRef.current = null
      await executeProfileSwitch(request)
    }
  }, [executeProfileSwitch])

  const activateProfile = useCallback(
    (profile: string, notifySuccess: boolean, force = false) => {
      if (!profilePageMountedRef.current) return Promise.resolve()

      if (
        !force &&
        currentProfileRef.current === profile &&
        switchRunnerRef.current === null
      ) {
        debugProfileSwitch('ALREADY_CURRENT_IGNORED', profile)
        return Promise.resolve()
      }

      if (
        latestSwitchTargetRef.current === profile &&
        switchRunnerRef.current
      ) {
        debugProfileSwitch('DUPLICATE_SWITCH_IGNORED', profile)
        return switchRunnerRef.current
      }

      latestSwitchTargetRef.current = profile
      queuedSwitchRef.current = { profile, notifySuccess, force }
      setSwitchTarget(profile)
      setVisibleSwitchingProfile(null)
      if (switchLoadingTimerRef.current) {
        window.clearTimeout(switchLoadingTimerRef.current)
      }
      switchLoadingTimerRef.current = window.setTimeout(() => {
        if (
          profilePageMountedRef.current &&
          latestSwitchTargetRef.current === profile
        ) {
          setVisibleSwitchingProfile(profile)
        }
      }, PROFILE_SWITCH_LOADING_DELAY)

      if (switchRunnerRef.current) {
        debugProfileSwitch('SWITCH_QUEUED', profile)
        return switchRunnerRef.current
      }

      const runner = runProfileSwitchQueue().finally(() => {
        if (switchRunnerRef.current === runner) {
          switchRunnerRef.current = null
          latestSwitchTargetRef.current = null
          if (switchLoadingTimerRef.current) {
            window.clearTimeout(switchLoadingTimerRef.current)
            switchLoadingTimerRef.current = null
          }
          if (profilePageMountedRef.current) {
            setSwitchTarget(null)
            setVisibleSwitchingProfile(null)
          }
        }
      })
      switchRunnerRef.current = runner
      return runner
    },
    [runProfileSwitchQueue],
  )

  const onSelect = async (profile: string, force: boolean) => {
    await activateProfile(profile, true, force)
  }

  useEffect(() => {
    let cancelled = false
    void (async () => {
      if (current) {
        await mutateProfiles()
        if (cancelled) return
        await activateProfile(current, false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [current, activateProfile, mutateProfiles])

  const onEnhance = useLockFn(async (notifySuccess: boolean) => {
    if (switchRunnerRef.current) {
      debugLog(
        `[Profile] 有profile正在切换中(${latestSwitchTargetRef.current})，跳过enhance操作`,
      )
      showNotice.info('profiles.page.feedback.notifications.switchBusy')
      return false
    }

    const currentProfiles = currentActivatings()
    setActivatings((prev) => [...new Set([...prev, ...currentProfiles])])

    try {
      const result = await mutate(() => enhanceProfiles(), {
        id: 'enhance-profiles',
        errorNotice: false,
      })
      if (!(result.ok && result.value === true)) return false
      mutateLogs()
      if (notifySuccess) {
        showNotice.success(
          'profiles.page.feedback.notifications.profileReactivated',
        )
      }
      return true
    } catch (err: any) {
      showNotice.error(
        'profiles.page.feedback.errors.enhanceFailed',
        profileFailure(err),
      )
      return false
    } finally {
      setActivatings([])
    }
  })

  const onDelete = useLockFn(async (uid: string) => {
    const current = profiles.current === uid
    try {
      setActivatings([...(current ? currentActivatings() : []), uid])
      await mutate(() => deleteProfile(uid), {
        id: 'delete-profile',
        errorNotice: false,
      })
      mutateProfiles()
      mutateLogs()
      if (current) {
        await onEnhance(false)
      }
    } catch (err: any) {
      showNotice.error(profileFailure(err))
    } finally {
      setActivatings([])
    }
  })

  const loadingCache = useProfileLoadingCache()
  const { updateRevisions: completedUpdateRevisions, timerRevisions } =
    useProfileUpdates()
  const setLoadingProfiles = useSetProfileLoading()

  const runProfileUpdates = useCallback(
    async (uids: string[]) => {
      if (uids.length === 0) return

      const throttleMutate = throttle(mutateProfiles, 2000, {
        trailing: true,
      })
      let cursor = 0
      let succeeded = 0
      const failures: string[] = []

      const updateOne = async (uid: string) => {
        try {
          // Per-uid id: the worker pool must not dedupe distinct subscriptions.
          await mutate(() => updateProfile(uid), {
            id: `update-profile:${uid}`,
            errorNotice: false,
          })
          succeeded += 1
          throttleMutate()
        } catch (err: any) {
          const name = safeProfileText(
            profileItems.find((item) => item.uid === uid)?.name ?? uid,
          )
          const subscriptionKey = subscriptionErrorKey(err)
          if (isSubscriptionProxyError(err))
            showProfileProxyFailure(uid, name, mutateProfiles, subscriptionKey)
          failures.push(
            `${name}: ${subscriptionKey ? t(subscriptionKey) : errorDetail(profileFailure(err))}`,
          )
        }
      }

      const worker = async () => {
        while (cursor < uids.length) {
          const uid = uids[cursor++]
          await updateOne(uid)
        }
      }

      try {
        const active = Math.min(PROFILE_UPDATE_WORKER_LIMIT, uids.length)
        await Promise.allSettled(Array.from({ length: active }, worker))
        if (failures.length > 0) {
          showNotice.error(
            'profiles.page.feedback.notifications.updatesFailed',
            {
              succeeded,
              failed: failures.length,
              errors: failures.join('\n'),
            },
          )
        } else {
          showNotice.success(
            'profiles.page.feedback.notifications.profilesUpdated',
            {
              count: succeeded,
            },
          )
        }
      } finally {
        throttleMutate.cancel()
        setLoadingProfiles(uids, false)
        void mutateProfiles()
      }
    },
    [mutateProfiles, setLoadingProfiles, profileItems, t],
  )
  const onUpdateAll = useLockFn(async () => {
    const items = profileItems.filter((e) => e.type === 'remote')
    const target = items
      .map((item) => item.uid!)
      .filter((uid) => !loadingCache.has(uid))

    setLoadingProfiles(target, true)
    await runProfileUpdates(target)
  })

  const onCopyLink = async () => {
    try {
      const text = await readText()
      if (text) {
        setUrl(text.trim())
        setImportInvalid(false)
      }
    } catch {
      showNotice.error('profiles.page.orbita.pasteFailed')
    }
    importInputRef.current?.focus()
  }

  const toggleBatchMode = () => {
    setBatchMode(!batchMode)
    if (!batchMode) {
      setSelectedProfiles(new Set())
    }
  }

  const toggleProfileSelection = (uid: string) => {
    setSelectedProfiles((prev) => {
      const newSet = new Set(prev)
      if (newSet.has(uid)) {
        newSet.delete(uid)
      } else {
        newSet.add(uid)
      }
      return newSet
    })
  }

  const selectAllProfiles = () => {
    setSelectedProfiles(new Set(profileItems.map((item) => item.uid!)))
  }

  const clearAllSelections = () => {
    setSelectedProfiles(new Set())
  }

  const isAllSelected = () => {
    return (
      profileItems.length > 0 && profileItems.length === selectedProfiles.size
    )
  }

  const getSelectionState = () => {
    if (selectedProfiles.size === 0) {
      return 'none'
    } else if (selectedProfiles.size === profileItems.length) {
      return 'all'
    } else {
      return 'partial'
    }
  }

  const deleteSelectedProfiles = useLockFn(async () => {
    if (selectedProfiles.size === 0) return

    try {
      const currentActivating =
        profiles.current && selectedProfiles.has(profiles.current)
          ? [profiles.current]
          : []

      setActivatings((prev) => [...new Set([...prev, ...currentActivating])])

      for (const uid of selectedProfiles) {
        await mutate(() => deleteProfile(uid), {
          id: 'delete-profile',
          errorNotice: false,
        })
      }

      await mutateProfiles()
      await mutateLogs()

      if (currentActivating.length > 0) {
        await onEnhance(false)
      }

      setSelectedProfiles(new Set())
      setBatchMode(false)

      showNotice.success('profiles.page.feedback.notifications.batchDeleted')
    } catch (err: any) {
      // Earlier deletions may already have succeeded.
      await mutateProfiles()
      showNotice.error(profileFailure(err))
    } finally {
      setActivatings([])
    }
  })

  // 卸载后不再执行尚未发送的切换意图。
  useEffect(() => {
    profilePageMountedRef.current = true
    return () => {
      profilePageMountedRef.current = false
      queuedSwitchRef.current = null
      latestSwitchTargetRef.current = null
      if (switchLoadingTimerRef.current) {
        window.clearTimeout(switchLoadingTimerRef.current)
        switchLoadingTimerRef.current = null
      }
    }
  }, [])

  const heroProfile = batchMode
    ? undefined
    : profileItems.find((item) => item.uid === profiles.current)
  const listedProfiles = heroProfile
    ? profileItems.filter((item) => item !== heroProfile)
    : profileItems
  const selection = getSelectionState()
  // The same handlers go to every card and extension row, so a page render (a
  // query settling, a keystroke in the link field) leaves the memoised rows
  // alone; they read this render's state when they run.
  const latestRef = useRef<{
    select: (uid: string, force: boolean) => void
    modules: (uid: string) => void
    save: (uid: string, previous?: string, next?: string) => void
    remove: (uid: string) => void
    pick: (uid: string) => void
    extension: (previous?: string, next?: string) => void
  }>(null)
  useLayoutEffect(() => {
    latestRef.current = {
      select: (uid, force) => void onSelect(uid, force),
      modules: (uid) => {
        selectModuleProfile(uid)
        void navigate('/modules')
      },
      save: (uid, previous, next) => {
        if (previous !== next && profiles.current === uid) void onEnhance(false)
      },
      remove: (uid) => {
        if (batchMode) toggleProfileSelection(uid)
        else void onDelete(uid)
      },
      pick: toggleProfileSelection,
      extension: (previous, next) => {
        if (previous !== next) void onEnhance(false)
      },
    }
  })
  const handlers = useMemo(
    () => ({
      select: (uid: string, force: boolean) =>
        latestRef.current?.select(uid, force),
      modules: (uid: string) => latestRef.current?.modules(uid),
      runtime: () => configRef.current?.open(),
      edit: (item: IProfileItem) => viewerRef.current?.edit(item),
      save: (uid: string, previous?: string, next?: string) =>
        latestRef.current?.save(uid, previous, next),
      remove: (uid: string) => latestRef.current?.remove(uid),
      pick: (uid: string) => latestRef.current?.pick(uid),
      extension: (previous?: string, next?: string) =>
        latestRef.current?.extension(previous, next),
    }),
    [],
  )
  const openImport = () => {
    setImportInvalid(false)
    setImportOpen(true)
    importInputRef.current?.focus()
  }
  const toolsEntries = (): OrbitaMenuEntry[] => [
    {
      id: 'create',
      icon: 'plus',
      label: t('profiles.page.orbita.create'),
      note: t('profiles.page.orbita.createNote'),
      run: () => viewerRef.current?.create(),
    },
    {
      id: 'batch',
      icon: 'grid',
      label: t('profiles.page.batch.title'),
      note: t('profiles.page.orbita.batchNote'),
      disabled: !profileItems.length,
      run: toggleBatchMode,
    },
    '-',
    {
      id: 'runtime',
      icon: 'file',
      label: t('profiles.components.orbitaCard.runtime'),
      note: t('profiles.page.orbita.runtimeNote'),
      run: () => configRef.current?.open(),
    },
    {
      id: 'reactivate',
      icon: 'refresh',
      label: t('profiles.components.orbitaCard.reactivate'),
      note: t('profiles.components.orbitaCard.reactivateNote'),
      disabled: activatings.length > 0 || !!switchTarget || !profiles.current,
      run: () => void onEnhance(true),
    },
  ]
  const pinnedCount = profileItems.filter((item) => item.pinned).length
  const renderProfile = (item: IProfileItem) => (
    <ProfileItem
      key={item.uid!}
      id={item.uid!}
      // The pinned and the rest sort apart, each counted from its own start.
      index={profileItems.indexOf(item) - (item.pinned ? 0 : pinnedCount)}
      group={item.pinned ? 'pinned' : 'rest'}
      selected={profiles.current === item.uid}
      activating={
        activatings.includes(item.uid!) || visibleSwitchingProfile === item.uid
      }
      itemData={item}
      timerUpdateRevision={timerRevisions.get(item.uid!) ?? 0}
      completedUpdateRevision={completedUpdateRevisions.get(item.uid!) ?? 0}
      mutateProfiles={mutateProfiles}
      onSelect={handlers.select}
      onModules={handlers.modules}
      onRuntime={handlers.runtime}
      onEdit={handlers.edit}
      onSave={handlers.save}
      onDelete={handlers.remove}
      batchMode={batchMode}
      isSelected={selectedProfiles.has(item.uid!)}
      onSelectionChange={handlers.pick}
    />
  )

  return (
    <div
      className="orbita-profiles-stage"
      data-scene={appearance.abysse_cosmic_enabled ? 'on' : 'off'}
    >
      <section
        id="page-profiles"
        className="orbita-profiles"
        aria-labelledby="profiles-title"
      >
        <header className="page-head">
          <div>
            <h2 id="profiles-title">{t('profiles.page.title')}</h2>
            <p id="profiles-sub">
              {profiles.items && !profileItems.length
                ? t('profiles.page.orbita.introEmpty')
                : t('profiles.page.orbita.intro')}
            </p>
          </div>
          <div className="head-actions">
            <button
              type="button"
              className="btn btn-ok"
              id="update-all"
              disabled={profileItems.every(
                (item) => item.type !== 'remote' || loadingCache.has(item.uid!),
              )}
              onClick={onUpdateAll}
            >
              <OrbitaIcon
                name="refresh"
                className={
                  profileItems.some(
                    (item) =>
                      item.type === 'remote' && loadingCache.has(item.uid!),
                  )
                    ? 'is-spinning'
                    : undefined
                }
              />
              {t('profiles.page.orbita.updateAll')}
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              id="add-file"
              onClick={() => viewerRef.current?.create('local')}
            >
              <OrbitaIcon name="file" />
              {t('profiles.page.orbita.fromFile')}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              id="add-sub"
              aria-controls="import-form"
              aria-expanded={importOpen}
              onClick={() => (importOpen ? setImportOpen(false) : openImport())}
            >
              <OrbitaIcon name="plus" />
              {t('profiles.page.orbita.add')}
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              id="profile-tools"
              title={t('profiles.page.orbita.tools')}
              aria-label={t('profiles.page.orbita.tools')}
              aria-haspopup="menu"
              aria-expanded={!!toolsMenu}
              onClick={(event) => {
                const element = event.currentTarget
                setToolsMenu((current) =>
                  current?.element === element ? null : { element },
                )
              }}
            >
              <OrbitaIcon name="more" />
            </button>
            <OrbitaMenu
              anchor={toolsMenu}
              label={t('profiles.page.orbita.tools')}
              entries={toolsEntries}
              onClose={() => setToolsMenu(null)}
            />
          </div>
        </header>

        {importOpen && (
          <form
            id="import-form"
            className={`import glass${importInvalid ? ' is-invalid' : ''}`}
            onSubmit={(event) => {
              event.preventDefault()
              if (!url.trim() || loading) return
              if (!isValidUrl(url.trim())) {
                setImportInvalid(true)
                showNotice.error('profiles.page.feedback.errors.invalidUrl')
                return
              }
              void onImport()
            }}
          >
            <label className="import-field">
              <OrbitaIcon name="link" />
              <input
                type="url"
                id="import-url"
                autoComplete="off"
                spellCheck={false}
                ref={importInputRef}
                value={url}
                disabled={loading}
                placeholder={t('profiles.page.orbita.importPlaceholder')}
                aria-label={t('profiles.page.orbita.importPlaceholder')}
                aria-invalid={importInvalid}
                onChange={(event) => {
                  setUrl(event.target.value)
                  setImportInvalid(false)
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && event.nativeEvent.isComposing)
                    event.preventDefault()
                  if (event.key === 'Escape') setImportOpen(false)
                }}
              />
            </label>
            <button
              className="btn btn-ghost"
              type="button"
              id="paste-url"
              disabled={loading}
              onClick={onCopyLink}
            >
              <OrbitaIcon name="clipboard" />
              {t('profiles.page.importForm.actions.paste')}
            </button>
            <button
              className="btn btn-primary"
              type="submit"
              id="import-go"
              disabled={loading || !url.trim()}
              aria-busy={loading}
            >
              {loading
                ? t('profiles.page.orbita.importing')
                : t('profiles.page.actions.import')}
            </button>
          </form>
        )}

        {(error || isStale) && (
          <div className="subs-alert glass" role="alert">
            <OrbitaIcon name="alert" />
            <span>{t('profiles.page.orbita.readFailed')}</span>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={onEmergencyRefresh}
            >
              <OrbitaIcon name="refresh" />
              {t('profiles.page.orbita.retry')}
            </button>
          </div>
        )}
        {batchMode && (
          <div className="subs-batch glass" role="toolbar">
            <strong>
              {t('profiles.page.orbita.batchSelected', {
                count: selectedProfiles.size,
              })}
            </strong>
            <small>{t('profiles.page.orbita.batchHint')}</small>
            <div className="subs-batch-actions">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={
                  isAllSelected() ? clearAllSelections : selectAllProfiles
                }
              >
                <OrbitaIcon name={selection === 'none' ? 'grid' : 'check'} />
                {isAllSelected()
                  ? t('profiles.page.batch.actions.deselectAll')
                  : t('profiles.page.batch.actions.selectAll')}
              </button>
              <button
                type="button"
                className="btn btn-danger btn-sm"
                disabled={!selectedProfiles.size}
                onClick={() => setBatchConfirm(true)}
              >
                <OrbitaIcon name="trash" />
                {t('profiles.page.batch.actions.delete')}
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={toggleBatchMode}
              >
                {t('profiles.page.batch.actions.done')}
              </button>
            </div>
          </div>
        )}

        <div className="subs" id="subs" aria-busy={fetchingProfiles}>
          {!profiles.items && fetchingProfiles && !error && (
            <p className="subs-loading glass" role="status">
              {t('profiles.page.orbita.loading')}
            </p>
          )}
          {!!profiles.items && !profileItems.length && !error && (
            <div className="subs-empty glass">
              <OrbitaIcon name="layers" />
              <strong>{t('profiles.page.orbita.emptyTitle')}</strong>
              <p>{t('profiles.page.orbita.emptyHint')}</p>
              <button
                type="button"
                className="btn btn-primary"
                onClick={openImport}
              >
                <OrbitaIcon name="plus" />
                {t('profiles.page.orbita.add')}
              </button>
            </div>
          )}
          <DragDropProvider
            key={profileDndRevision}
            sensors={profileSensors}
            onDragEnd={onDragEnd}
          >
            {heroProfile && renderProfile(heroProfile)}
            {listedProfiles.length > 0 && (
              <div
                className="sub-list glass"
                aria-label={t('profiles.page.orbita.list')}
              >
                {listedProfiles.map((item) => renderProfile(item))}
              </div>
            )}
          </DragDropProvider>

          {!simple && (
            <section
              className="sub-ext glass"
              aria-labelledby="profile-ext-title"
            >
              <div className="sub-ext-head">
                <h3 id="profile-ext-title">
                  {t('profiles.page.orbita.extensions')}
                </h3>
                <small>{t('profiles.page.orbita.extensionsHint')}</small>
              </div>
              <ProfileMore id="Merge" onSave={handlers.extension} />
              <ProfileMore
                id="Script"
                logInfo={chainLogs.Script}
                onSave={handlers.extension}
              />
            </section>
          )}
        </div>

        {batchConfirmUsed && (
          <BaseDialog
            className="abysse-profile-dialog abysse-profile-confirm-dialog"
            title={t('profiles.modals.confirmDelete.title')}
            open={batchConfirm}
            okBtn={t('shared.actions.confirm')}
            cancelBtn={t('shared.actions.cancel')}
            onOk={() => {
              setBatchConfirm(false)
              void deleteSelectedProfiles()
            }}
            onClose={() => setBatchConfirm(false)}
            onCancel={() => setBatchConfirm(false)}
          >
            {t('profiles.page.orbita.deleteSelection', {
              count: selectedProfiles.size,
            })}
          </BaseDialog>
        )}
        <ProfileViewer
          ref={viewerRef}
          onChange={async (isActivating) => {
            await mutateProfiles()
            if (isActivating) await onEnhance(false)
          }}
        />
        <ConfigViewer ref={configRef} />
      </section>
    </div>
  )
}

export default ProfilePage
