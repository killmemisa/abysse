import { Channel } from '@tauri-apps/api/core'
import { useLockFn } from 'ahooks'
import dayjs from 'dayjs'
import { useEffect, useRef, useState } from 'react'

import '@/components/orbita/tools.css'
import { countryName } from '@/components/orbita/countries'
import { OrbitaIcon } from '@/components/profile/orbita-icon'
import {
  checkMediaUnlock,
  checkMediaUnlockItem,
  getUnlockItems,
  type UnlockItem,
} from '@/services/cmds'
import { showNotice } from '@/services/notice-service'

import { cachedNodeLabel, useToolText } from './tool-format'

const UNLOCK_RESULTS_STORAGE_KEY = 'clash_verge_unlock_results'

type StatusKey =
  | 'pending'
  | 'yes'
  | 'no'
  | 'soon'
  | 'risky'
  | 'completed'
  | 'failed'
  | 'failedNetwork'
  | 'disallowedIsp'
  | 'originalsOnly'
  | 'noDisney'
  | 'unsupportedRegion'
type Tone = 'ok' | 'bad' | 'warn' | 'idle'

const EXACT: Record<string, [StatusKey, Tone]> = {
  Pending: ['pending', 'idle'],
  Yes: ['yes', 'ok'],
  No: ['no', 'bad'],
  Soon: ['soon', 'warn'],
  Risky: ['risky', 'warn'],
  Completed: ['completed', 'ok'],
  'Originals Only': ['originalsOnly', 'warn'],
  'Disallowed ISP': ['disallowedIsp', 'bad'],
  'No (IP Banned By Disney+)': ['noDisney', 'bad'],
  'Unsupported Country/Region': ['unsupportedRegion', 'bad'],
  'Failed (Network Connection)': ['failedNetwork', 'bad'],
}

/** The checker's status words, sorted into what the list says and how it marks it. */
const statusOf = (status: string): [StatusKey | null, Tone] =>
  EXACT[status] ??
  (status.startsWith('Failed')
    ? ['failed', 'warn']
    : status.startsWith('Yes')
      ? ['yes', 'ok']
      : status.startsWith('No') || status === 'Blocked'
        ? ['no', 'bad']
        : [null, 'idle'])

const normalizeUnlockName = (name: string) => name.trim().toLowerCase()

const getStatusPriority = (status: string) => (status === 'Pending' ? 0 : 1)
const mergeOptionalFields = (preferred: UnlockItem, fallback: UnlockItem) => ({
  ...preferred,
  region: preferred.region ?? fallback.region,
  check_time: preferred.check_time ?? fallback.check_time,
})

const dedupeUnlockItems = (items: UnlockItem[]) => {
  const map = new Map<string, UnlockItem>()

  items.forEach((item) => {
    const key = normalizeUnlockName(item.name)
    const existing = map.get(key)

    if (!existing) {
      map.set(key, item)
      return
    }

    const existingPriority = getStatusPriority(existing.status)
    const itemPriority = getStatusPriority(item.status)

    if (itemPriority > existingPriority) {
      map.set(key, mergeOptionalFields(item, existing))
      return
    }

    if (itemPriority < existingPriority) {
      map.set(key, mergeOptionalFields(existing, item))
      return
    }

    map.set(key, mergeOptionalFields(item, existing))
  })

  return Array.from(map.values())
}

/** The region check's «Доступ к сервисам» tab: whether services open through Abysse. */
export function ServiceAccess() {
  const { t, language } = useToolText()

  const [unlockItems, setUnlockItems] = useState<UnlockItem[]>([])
  const unlockItemsRef = useRef<UnlockItem[]>([])
  const [isCheckingAll, setIsCheckingAll] = useState(false)
  const [loadingItems, setLoadingItems] = useState<string[]>([])

  const saveResultsToStorage = (items: UnlockItem[]) => {
    try {
      localStorage.setItem(UNLOCK_RESULTS_STORAGE_KEY, JSON.stringify(items))
    } catch (err) {
      console.error('Failed to save results to storage:', err)
    }
  }

  useEffect(() => {
    let storedItems: UnlockItem[] = []
    try {
      const itemsJson = localStorage.getItem(UNLOCK_RESULTS_STORAGE_KEY)
      if (itemsJson) {
        storedItems = dedupeUnlockItems(JSON.parse(itemsJson) as UnlockItem[])
      }
    } catch (err) {
      console.error('Failed to load results from storage:', err)
    }

    void (async () => {
      try {
        const defaultItems = await getUnlockItems()
        const existingMap = new Map(
          storedItems.map((item) => [normalizeUnlockName(item.name), item]),
        )
        const mergedItems = defaultItems.map((item) => {
          const matchedItem = existingMap.get(normalizeUnlockName(item.name))
          return matchedItem ? { ...matchedItem, name: item.name } : item
        })

        const sortedItems = mergedItems.sort((a, b) =>
          a.name.localeCompare(b.name),
        )
        unlockItemsRef.current = sortedItems
        setUnlockItems(sortedItems)
      } catch (err: any) {
        console.error('Failed to get unlock items:', err)
      }
    })()
  }, [])

  const checkAllMedia = useLockFn(async () => {
    const onComplete = new Channel<UnlockItem>((result) => {
      const updatedItems = unlockItemsRef.current.map((item) =>
        item.name === result.name ? result : item,
      )
      unlockItemsRef.current = updatedItems
      setUnlockItems(updatedItems)
      setLoadingItems((items) => items.filter((name) => name !== result.name))
    })

    try {
      setIsCheckingAll(true)
      setLoadingItems(unlockItems.map((item) => item.name))
      const result = await checkMediaUnlock(onComplete)
      const sortedItems = result.sort((a, b) => a.name.localeCompare(b.name))

      unlockItemsRef.current = sortedItems
      setUnlockItems(sortedItems)
      saveResultsToStorage(sortedItems)
    } catch (err: any) {
      showNotice.error('tests.unlock.page.messages.detectionTimeout', err)
      console.error('Failed to check media unlock:', err)
    } finally {
      setLoadingItems([])
      setIsCheckingAll(false)
    }
  })

  const checkSingleMedia = async (name: string) => {
    setLoadingItems((items) => [...items, name])
    try {
      const result = await checkMediaUnlockItem(name)
      const updatedItems = unlockItemsRef.current.map((item) =>
        item.name === name ? result : item,
      )

      unlockItemsRef.current = updatedItems
      setUnlockItems(updatedItems)
      saveResultsToStorage(updatedItems)
    } catch (err: any) {
      showNotice.error(
        'tests.unlock.page.messages.detectionFailedWithName',
        { name },
        err,
      )
      console.error(`Failed to check ${name}:`, err)
    } finally {
      setLoadingItems((items) => items.filter((item) => item !== name))
    }
  }

  // The checker writes the region as a flag and a code ("🇺🇸US"); the list names the
  // country the way server names do (the short name, not the long official form).
  const regionOf = (region?: string | null) => {
    const code = region?.match(/([A-Z]{2})$/)?.[1]
    return code
      ? cachedNodeLabel(countryName(code, 'en'), language)
      : region || ''
  }

  const total = unlockItems.length
  const done = total - loadingItems.length

  return (
    <div className="sgroup glass tool-cq service-access">
      <div className="sgroup-head">
        <div className="sgroup-title">
          <strong>{t('region.services.title')}</strong>
          <small>{t('region.services.hint')}</small>
        </div>
        <button
          type="button"
          className="btn btn-primary"
          aria-busy={isCheckingAll}
          disabled={total === 0 || isCheckingAll || loadingItems.length > 0}
          onClick={() => void checkAllMedia()}
        >
          <OrbitaIcon
            name="refresh"
            className={isCheckingAll ? 'is-spinning' : ''}
          />
          {isCheckingAll
            ? `${t('tools.checking')} ${t('tools.progress', { done, total })}`
            : t('tests.page.actions.testAll')}
        </button>
      </div>
      {total === 0 ? (
        <div className="tool-state" role="status">
          <OrbitaIcon name="shield" />
          <strong>{t('tools.unlock.emptyTitle')}</strong>
          <span>{t('tools.unlock.emptyHint')}</span>
        </div>
      ) : (
        <div className="tool-rows is-split">
          {unlockItems.map((item) => {
            const loading = loadingItems.includes(item.name)
            const [key, tone] = statusOf(item.status)
            const region = regionOf(item.region)
            const status = loading
              ? t('tools.checking')
              : [key ? t(`tools.unlock.status.${key}`) : item.status, region]
                  .filter(Boolean)
                  .join(' · ')
            const dot = loading
              ? ' is-run'
              : tone === 'idle'
                ? ''
                : ` is-${tone}`
            return (
              <div className="tool-row" key={item.name}>
                <span className={`status-dot-sm${dot}`} />
                <span className="tool-row-copy">
                  <strong>{item.name}</strong>
                  <small
                    className={
                      !loading && tone !== 'idle' ? `is-${tone}` : undefined
                    }
                    // Some checkers explain a failure in Chinese; only plain detail is shown.
                    title={
                      key === 'failed' &&
                      !loading &&
                      /^[\x20-\x7e]+$/.test(item.status)
                        ? item.status
                        : undefined
                    }
                  >
                    {status}
                  </small>
                </span>
                <span className="tool-row-side">
                  {item.check_time && !loading && (
                    <span>
                      {t('tools.unlock.checkedAt', {
                        time: dayjs(item.check_time).fromNow(),
                      })}
                    </span>
                  )}
                  <button
                    type="button"
                    className="icon-btn"
                    title={t('tools.unlock.check', { name: item.name })}
                    aria-label={t('tools.unlock.check', { name: item.name })}
                    disabled={loading || isCheckingAll}
                    onClick={() => void checkSingleMedia(item.name)}
                  >
                    <OrbitaIcon
                      name="refresh"
                      className={loading ? 'is-spinning' : ''}
                    />
                  </button>
                </span>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
