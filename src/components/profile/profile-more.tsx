import { useLockFn } from 'ahooks'
import { memo, useCallback, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { EditorViewer } from '@/components/profile/editor-viewer'
import { useEditorDocument } from '@/hooks/use-editor-document'
import { viewProfile, readProfileFile, saveProfileFile } from '@/services/cmds'
import { mutate } from '@/services/mutate'
import { showNotice } from '@/services/notice-service'

import { EnhanceHint } from './enhance-hint'
import { LogViewer } from './log-viewer'
import { OrbitaIcon } from './orbita-icon'
import {
  OrbitaMenu,
  type OrbitaMenuAnchor,
  type OrbitaMenuEntry,
} from './orbita-menu'
import { profileFailure } from './profile-feedback'

interface Props {
  logInfo?: [string, string][]
  id: 'Merge' | 'Script'
  onSave?: (prev?: string, curr?: string) => void
}

const EMPTY_LOG_INFO: [string, string][] = []

// Default global extend script content (mirrors `ITEM_SCRIPT` in
// src-tauri/src/utils/tmpl.rs).
const DEFAULT_SCRIPT = `// Define main function (script entry)

function main(config, profileName) {
  return config;
}
`

// profile enhanced item
const ProfileMoreBase = (props: Props) => {
  const { id, logInfo, onSave } = props

  const entries = logInfo ?? EMPTY_LOG_INFO
  const { t } = useTranslation()
  const [menu, setMenu] = useState<OrbitaMenuAnchor | null>(null)
  const [fileOpen, setFileOpen] = useState(false)
  const [logOpen, setLogOpen] = useState(false)

  const loadDocument = useCallback(() => readProfileFile(id), [id])
  const document = useEditorDocument({
    open: fileOpen,
    load: loadDocument,
  })

  const onEditFile = () => {
    setMenu(null)
    setFileOpen(true)
  }

  const onOpenFile = useLockFn(async () => {
    try {
      await mutate(() => viewProfile(id), {
        id: 'view-profile',
        errorNotice: false,
      })
    } catch (err) {
      showNotice.error(profileFailure(err))
    }
  })

  const hasError = entries.some(([level]) => level === 'exception')

  const globalTitles: Record<Props['id'], string> = {
    Merge: 'profiles.components.more.global.merge',
    Script: 'profiles.components.more.global.script',
  }

  const handleSave = useLockFn(async () => {
    const currentValue = document.value
    const result = await mutate(() => saveProfileFile(id, currentValue), {
      id: `save-profile-file:${id}`,
      errorNotice: false,
    })
    if (!(result.ok && result.value === true)) {
      await document.reload()
      return
    }
    onSave?.(document.savedValue, currentValue)
    document.markSaved(currentValue)
  })

  const handleResetToDefault = useCallback(() => {
    document.setValue(DEFAULT_SCRIPT)
  }, [document])

  const titleKey =
    id === 'Merge'
      ? 'profiles.page.orbita.merge'
      : 'profiles.page.orbita.script'
  const hintKey =
    id === 'Merge'
      ? 'profiles.page.orbita.mergeHint'
      : 'profiles.page.orbita.scriptHint'
  const entriesMenu = (): OrbitaMenuEntry[] => [
    {
      id: 'edit-file',
      icon: 'edit',
      label: t('profiles.page.orbita.edit'),
      run: onEditFile,
    },
    {
      id: 'open-file',
      icon: 'folder',
      label: t('profiles.page.orbita.openFile'),
      run: () => void onOpenFile(),
    },
    id === 'Script' && {
      id: 'script-log',
      icon: 'logs',
      label: t('profiles.modals.logViewer.title'),
      note: hasError ? t('profiles.page.orbita.scriptLogError') : undefined,
      run: () => setLogOpen(true),
    },
  ]

  return (
    <>
      <div
        className="sub-row"
        data-extension={id}
        onDoubleClick={onEditFile}
        onContextMenu={(event) => {
          event.preventDefault()
          setMenu({
            element: event.currentTarget,
            position: { top: event.clientY, left: event.clientX },
          })
        }}
      >
        <span className="sub-row-icon is-code" aria-hidden="true">
          {id === 'Merge' ? '{ }' : 'JS'}
        </span>
        <div className="sub-row-main">
          <strong>{t(titleKey)}</strong>
          <small>{t(hintKey)}</small>
        </div>
        <div className="sub-row-actions">
          {id === 'Script' && hasError && (
            <button
              type="button"
              className="icon-btn is-bad"
              data-action="script-log"
              title={t('profiles.page.orbita.scriptLogError')}
              aria-label={t('profiles.page.orbita.scriptLogError')}
              onClick={() => setLogOpen(true)}
            >
              <OrbitaIcon name="alert" />
            </button>
          )}
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            data-action="edit-file"
            onClick={onEditFile}
          >
            <OrbitaIcon name="edit" />
            {t('profiles.page.orbita.edit')}
          </button>
          <button
            type="button"
            className="icon-btn"
            data-action="more"
            aria-haspopup="menu"
            aria-expanded={!!menu}
            aria-label={t('profiles.page.orbita.extensionMore', {
              name: t(titleKey),
            })}
            title={t('profiles.components.orbitaCard.more')}
            onClick={(event) => {
              const element = event.currentTarget
              setMenu((current) =>
                current?.element === element ? null : { element },
              )
            }}
          >
            <OrbitaIcon name="more" />
          </button>
        </div>
      </div>

      <OrbitaMenu
        anchor={menu}
        label={t('profiles.page.orbita.extensionMore', { name: t(titleKey) })}
        entries={entriesMenu}
        onClose={() => setMenu(null)}
      />
      {fileOpen && (
        <EditorViewer
          open={true}
          title={t(globalTitles[id])}
          description={
            <EnhanceHint
              stage={id === 'Merge' ? 'globalMerge' : 'globalScript'}
            />
          }
          value={document.value}
          language={id === 'Merge' ? 'yaml' : 'javascript'}
          path={`profile-more:${id}.${id === 'Merge' ? 'yaml' : 'js'}`}
          loading={document.loading}
          dirty={document.dirty}
          onChange={document.setValue}
          onSave={handleSave}
          onResetToDefault={id === 'Script' ? handleResetToDefault : undefined}
          onClose={() => setFileOpen(false)}
        />
      )}
      {logOpen && (
        <LogViewer
          open={logOpen}
          logInfo={entries}
          onClose={() => setLogOpen(false)}
        />
      )}
    </>
  )
}

export const ProfileMore = memo(ProfileMoreBase)
