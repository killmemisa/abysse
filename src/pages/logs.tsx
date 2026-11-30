import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import {
  BaseSearchBox,
  type SearchState,
  VirtualList,
  type VirtualListHandle,
} from '@/components/base'
import LogItem from '@/components/log/log-item'
import { Segmented } from '@/components/orbita/segmented'
import { OrbitaIcon } from '@/components/profile/orbita-icon'
import { useClashLog } from '@/hooks/use-clash-log'
import { useLogData } from '@/hooks/use-log-data'
import { showNotice } from '@/services/notice-service'

const LEVELS = ['all', 'info', 'warn', 'err', 'debug'] as const
const LEVEL_LABELS = {
  all: 'logs.orbita.levels.all',
  info: 'logs.orbita.levels.info',
  warn: 'logs.orbita.levels.warn',
  err: 'logs.orbita.levels.err',
  debug: 'logs.orbita.levels.debug',
} as const
const EMPTY: ILogItem[] = []

const textOf = (item: ILogItem) =>
  `${item.time || ''} ${item.type} ${item.payload}`

const LogPage = () => {
  const { t } = useTranslation()
  const [clashLog, setClashLog] = useClashLog()
  const enabled = clashLog.enable
  const level = clashLog.logFilter
  const [match, setMatch] = useState(() => (_: string) => true)
  const [searchState, setSearchState] = useState<SearchState>()
  const {
    response: { data: logData },
    refreshGetClashLog,
  } = useLogData()
  const lines = useMemo(
    () =>
      (logData ?? EMPTY).filter(
        (item) =>
          (level === 'all' || item.type.includes(level)) &&
          match(textOf(item)),
      ),
    [logData, level, match],
  )
  const last = lines.length ? lines[lines.length - 1] : null

  const listRef = useRef<VirtualListHandle>(null)
  const nearBottomRef = useRef(true)
  // The last line that was on screen when the reader scrolled away from the end.
  const [leftAt, setLeftAt] = useState<ILogItem | null>(null)
  useEffect(() => {
    if (nearBottomRef.current && lines.length)
      listRef.current?.scrollToIndex(lines.length - 1)
  }, [lines.length])

  const copyVisible = async () => {
    try {
      await writeText(lines.map(textOf).join('\n'))
      showNotice.success(
        'shared.feedback.notifications.common.copySuccess',
        1200,
      )
    } catch (error) {
      showNotice.error(error)
    }
  }

  return (
    <section className="page page-logs is-current" aria-label={t('logs.page.title')}>
      <header className="page-head">
        <div>
          <h2>{t('logs.page.title')}</h2>
          <p>{t('logs.orbita.summary')}</p>
        </div>
        <div className="head-actions">
          <label className="search">
            <OrbitaIcon name="search" />
            <BaseSearchBox
              placeholder={t('logs.orbita.search')}
              onSearch={(matcher, state) => {
                setMatch(() => matcher)
                setSearchState(state)
              }}
            />
          </label>
          <button
            type="button"
            className="btn btn-ghost icon-only"
            aria-pressed={!enabled}
            title={t(enabled ? 'shared.actions.pause' : 'shared.actions.resume')}
            aria-label={t(
              enabled ? 'shared.actions.pause' : 'shared.actions.resume',
            )}
            onClick={() =>
              setClashLog((previous) => ({ ...previous!, enable: !enabled }))
            }
          >
            <OrbitaIcon name={enabled ? 'pause' : 'play'} />
          </button>
          <button
            type="button"
            className="btn btn-ghost icon-only"
            title={t('logs.orbita.copyVisible')}
            aria-label={t('logs.orbita.copyVisible')}
            disabled={!lines.length}
            onClick={() => void copyVisible()}
          >
            <OrbitaIcon name="copy" />
          </button>
          <button
            type="button"
            className="btn btn-danger icon-only"
            title={t('shared.actions.clear')}
            aria-label={t('shared.actions.clear')}
            disabled={!logData?.length}
            onClick={() => refreshGetClashLog(true)}
          >
            <OrbitaIcon name="trash" />
          </button>
        </div>
      </header>
      <Segmented
        label={t('logs.columns.level')}
        value={level}
        options={LEVELS.map((value) => ({
          value,
          label: t(LEVEL_LABELS[value]),
        }))}
        onChange={(logFilter) =>
          setClashLog((previous) => ({ ...previous!, logFilter }))
        }
      />
      <div className="console glass">
        {lines.length ? (
          <div className="console-body" aria-label={t('logs.orbita.journal')}>
            <VirtualList
              ref={listRef}
              count={lines.length}
              estimateSize={21}
              overscan={12}
              style={{ height: '100%', overscrollBehavior: 'contain' }}
              renderItem={(index) => (
                <LogItem value={lines[index]} searchState={searchState} />
              )}
              onScroll={(event) => {
                const element = event.currentTarget as HTMLDivElement
                const near =
                  element.scrollHeight -
                    element.scrollTop -
                    element.clientHeight <=
                  24
                if (near === nearBottomRef.current) return
                nearBottomRef.current = near
                setLeftAt(near ? null : last)
              }}
            />
          </div>
        ) : (
          <div className="empty">
            <OrbitaIcon name="logs" />
            <strong>{t('logs.orbita.emptyTitle')}</strong>
            <span>
              {t(
                logData?.length
                  ? 'logs.orbita.emptySearch'
                  : enabled
                    ? 'logs.orbita.emptyHint'
                    : 'logs.orbita.emptyPaused',
              )}
            </span>
          </div>
        )}
        {leftAt && last && leftAt !== last && (
          <button
            type="button"
            className="new-lines"
            onClick={() => listRef.current?.scrollToIndex(lines.length - 1)}
          >
            <OrbitaIcon name="arrow-down" />
            <span>{t('logs.orbita.newLines')}</span>
          </button>
        )}
      </div>
    </section>
  )
}

export default LogPage
