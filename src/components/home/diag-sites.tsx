import {
  DragDropProvider,
  PointerSensor,
  type DragEndEvent,
} from '@dnd-kit/react'
import { isSortable } from '@dnd-kit/react/sortable'
import { nanoid } from 'nanoid'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import apple from '@/assets/image/test/apple.svg?raw'
import github from '@/assets/image/test/github.svg?raw'
import google from '@/assets/image/test/google.svg?raw'
import youtube from '@/assets/image/test/youtube.svg?raw'
import { SortableItem } from '@/components/base'
import { OrbitaIcon } from '@/components/profile/orbita-icon'
import { TestViewer, type TestViewerRef } from '@/components/test/test-viewer'
import { useVerge } from '@/hooks/use-verge'
import { cmdTestDelay } from '@/services/cmds'
import { showNotice } from '@/services/notice-service'
import { useTestAllCounter } from '@/store/app-store-context'
import { classifyDelay, DEFAULT_DELAY_TIMEOUT } from '@/utils/delay'

import { useToolText } from './tool-format'

const DEFAULT_TEST_LIST = [
  { uid: nanoid(), name: 'Apple', url: 'https://www.apple.com', icon: apple },
  {
    uid: nanoid(),
    name: 'GitHub',
    url: 'https://www.github.com',
    icon: github,
  },
  {
    uid: nanoid(),
    name: 'Google',
    url: 'https://www.google.com',
    icon: google,
  },
  {
    uid: nanoid(),
    name: 'YouTube',
    url: 'https://www.youtube.com',
    icon: youtube,
  },
]

const hostOf = (url?: string | null) => {
  if (!url) return ''
  try {
    return new URL(url).host.replace(/^www\./, '')
  } catch {
    return url
  }
}

interface RowProps {
  item: IVergeTestItem
  index: number
  onEdit: (item: IVergeTestItem) => void
  onDelete: (uid: string) => void
}

/** One site with its own check; the page-wide check runs every row's check at once. */
function SiteRow({ item, index, onEdit, onDelete }: RowProps) {
  const { t } = useToolText()
  const [delay, setDelay] = useState(-1)
  const { uid, name, url } = item

  const check = useCallback(async () => {
    if (!url) return
    setDelay(-2)
    try {
      setDelay(await cmdTestDelay(url))
    } catch (err) {
      // A failed check must not leave the row waiting.
      setDelay(-1)
      showNotice.error(err)
    }
  }, [url])

  // The page-wide check bumps a counter; the first value is the one already there.
  const counter = useTestAllCounter()
  const checkRef = useRef(check)
  checkRef.current = check
  const mountedRef = useRef(false)
  useEffect(() => {
    if (!mountedRef.current) {
      mountedRef.current = true
      return
    }
    void checkRef.current()
  }, [counter])

  const state = classifyDelay(delay, DEFAULT_DELAY_TIMEOUT)
  const tone =
    state === 'measured'
      ? 'ok'
      : state === 'testing'
        ? 'run'
        : state === 'untested'
          ? ''
          : 'bad'
  const label = name || hostOf(url)

  return (
    <SortableItem id={uid!} index={index}>
      {({ ref, handleRef, style }) => (
        <div className="tool-row" ref={ref} style={{ ...style, borderRadius: 0 }}>
          <button
            type="button"
            className="tool-grip"
            ref={handleRef}
            title={t('tools.diagnostics.sites.reorder')}
            aria-label={t('tools.diagnostics.sites.reorder')}
          >
            <OrbitaIcon name="grip" />
          </button>
          <span className={`status-dot-sm${tone ? ` is-${tone}` : ''}`} />
          <span className="tool-row-copy">
            <strong>{label}</strong>
            <small title={url ?? undefined}>{hostOf(url)}</small>
          </span>
          <span className="tool-row-side">
            <span className="row-tools">
              <button
                type="button"
                className="icon-btn"
                title={t('tools.diagnostics.sites.edit', { name: label })}
                aria-label={t('tools.diagnostics.sites.edit', { name: label })}
                onClick={() => onEdit(item)}
              >
                <OrbitaIcon name="edit" />
              </button>
              <button
                type="button"
                className="icon-btn"
                title={t('tools.diagnostics.sites.delete', { name: label })}
                aria-label={t('tools.diagnostics.sites.delete', {
                  name: label,
                })}
                onClick={() => onDelete(uid!)}
              >
                <OrbitaIcon name="trash" />
              </button>
            </span>
            <span
              className={`tool-result${tone === 'ok' || tone === 'bad' ? ` is-${tone}` : ''}`}
              title={
                state === 'untested'
                  ? t('tools.diagnostics.sites.untested')
                  : undefined
              }
            >
              {state === 'testing'
                ? t('tools.checking')
                : state === 'measured'
                  ? `${delay}\u00a0${t('home.abysse.ms')}`
                  : state === 'untested'
                    ? '—'
                    : t('tools.diagnostics.sites.blocked')}
            </span>
            <button
              type="button"
              className="icon-btn"
              title={t('tools.diagnostics.sites.check', { name: label })}
              aria-label={t('tools.diagnostics.sites.check', { name: label })}
              disabled={state === 'testing'}
              onClick={() => void check()}
            >
              <OrbitaIcon
                name="refresh"
                className={state === 'testing' ? 'is-spinning' : ''}
              />
            </button>
          </span>
        </div>
      )}
    </SortableItem>
  )
}

/** The mockup's sites section: the sites the diagnostics checks, editable and in the user's order. */
export function DiagSites() {
  const { t } = useToolText()
  const { verge, mutateVerge, patchVerge } = useVerge()
  const viewerRef = useRef<TestViewerRef>(null)
  const testList = useMemo(
    () => verge?.test_list ?? DEFAULT_TEST_LIST,
    [verge?.test_list],
  )
  const proxied = !!(verge?.enable_system_proxy || verge?.enable_tun_mode)

  // The default list is written once, the first time the settings arrive without one.
  useEffect(() => {
    if (verge && !verge.test_list) void patchVerge({ test_list: DEFAULT_TEST_LIST })
  }, [verge, patchVerge])

  const onChange = useCallback(
    (uid: string, patch?: Partial<IVergeTestItem>) => {
      if (!patch) {
        void mutateVerge()
        return
      }
      const next = testList.map((item) =>
        item.uid === uid ? { ...item, ...patch } : item,
      )
      void mutateVerge({ ...verge, test_list: next }, false)
    },
    [testList, verge, mutateVerge],
  )

  const onDelete = useCallback(
    (uid: string) => {
      const next = testList.filter((item) => item.uid !== uid)
      void patchVerge({ test_list: next })
      void mutateVerge({ ...verge, test_list: next }, false)
    },
    [testList, verge, patchVerge, mutateVerge],
  )

  const onEdit = useCallback(
    (item: IVergeTestItem) => viewerRef.current?.edit(item),
    [],
  )

  const onDragEnd = useCallback(
    (event: DragEndEvent) => {
      const { operation, canceled } = event
      const { source, target } = operation
      if (canceled || !target || !isSortable(source)) return
      const { index: to, initialIndex: from } = source.sortable
      if (
        from < 0 ||
        to < 0 ||
        from >= testList.length ||
        to >= testList.length ||
        from === to
      )
        return
      const next = [...testList]
      const [moved] = next.splice(from, 1)
      next.splice(to, 0, moved)
      // The list moves at once; the settings file is written when the window is idle.
      void mutateVerge({ ...verge, test_list: next }, false)
      const save = () => void patchVerge({ test_list: next })
      if (window.requestIdleCallback) window.requestIdleCallback(save)
      else setTimeout(save, 0)
    },
    [testList, verge, mutateVerge, patchVerge],
  )

  return (
    <section
      className="sgroup glass tool-cq"
      aria-label={t('tools.diagnostics.sites.title')}
    >
      <div className="sgroup-head">
        <div className="sgroup-title">
          {t('tools.diagnostics.sites.title')}
          <small>
            {proxied
              ? t('tools.diagnostics.sites.viaAbysse')
              : t('tools.diagnostics.sites.direct')}
          </small>
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => viewerRef.current?.create()}
        >
          <OrbitaIcon name="plus" />
          {t('tools.diagnostics.sites.add')}
        </button>
      </div>
      <DragDropProvider sensors={[PointerSensor]} onDragEnd={onDragEnd}>
        <div className="tool-rows is-split">
          {testList.map((item, index) => (
            <SiteRow
              key={item.uid}
              item={item}
              index={index}
              onEdit={onEdit}
              onDelete={onDelete}
            />
          ))}
          {testList.length === 0 && (
            <div className="tool-empty">
              {t('tools.diagnostics.sites.empty')}
            </div>
          )}
        </div>
      </DragDropProvider>
      <TestViewer ref={viewerRef} onChange={onChange} />
    </section>
  )
}
