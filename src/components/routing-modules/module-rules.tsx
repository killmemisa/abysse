import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { useTranslation } from 'react-i18next'

import type { BuiltinModule } from '@/services/routing-modules'

import { ModuleIcon } from './module-icon'
import { builtinRules, type RuleGroup } from './module-presentation'

// Adobe lists about eighty programs: longer groups open on request.
const SHOWN_LINES = 6

const groupIcons = {
  sites: 'globe',
  programs: 'app',
  networks: 'network',
} as const

interface ModuleRulesProps {
  name: string
  badge: ReactNode
  module: BuiltinModule
  /** Path patterns of the browser module, from the browser chosen in settings. */
  paths?: readonly string[]
  /** The card's place in the list, from 1. */
  position: number
  total: number
  /** The route as the card's trigger shows it, without the chevron. */
  route: ReactNode
  kind: string
  /** The module follows the subscription and adds no lines. */
  inactive: boolean
  /** The chosen server or group is gone: the lines block the traffic. */
  missing: boolean
  /** A server or group: the core adds a REJECT line after each line. */
  throughTarget: boolean
  onClose: () => void
}

function RuleLine({ line }: { line: string }) {
  const comma = line.indexOf(',')
  return (
    <code>
      <span className="rt-code-type">{line.slice(0, comma + 1)}</span>
      {line.slice(comma + 1)}
    </code>
  )
}

function Group({ group, module }: { group: RuleGroup; module: BuiltinModule }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const rest = group.lines.length - SHOWN_LINES
  const lines =
    open || rest <= 1 ? group.lines : group.lines.slice(0, SHOWN_LINES)
  return (
    <section className="rt-rules-group">
      <header>
        <span className="rt-rules-ic" aria-hidden="true">
          <ModuleIcon name={groupIcons[group.kind]} />
        </span>
        <strong>{t(`modules.rules.groups.${group.kind}`)}</strong>
        {group.lines.length > 1 && (
          <span className="chip">{group.lines.length}</span>
        )}
      </header>
      <p>
        {group.kind === 'sites'
          ? t('modules.rules.groups.sitesHint', { name: module.geosite }) +
            (module.domains.length > 0
              ? ' ' + t('modules.rules.groups.sitesOwn')
              : '')
          : group.kind === 'programs'
            ? t('modules.rules.groups.programsHint')
            : t('modules.rules.groups.networksHint')}
      </p>
      <div className="rt-code">
        {lines.map((line) => (
          <RuleLine key={line} line={line} />
        ))}
      </div>
      {rest > 1 && (
        <button
          type="button"
          className="rt-more"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <ModuleIcon name="chevron-down" />
          {open
            ? t('modules.rules.less')
            : t('modules.rules.more', { count: rest })}
        </button>
      )}
    </section>
  )
}

/** A read-only sheet with the rule lines a built-in module puts before the subscription's rules. */
export function ModuleRules({
  name,
  badge,
  module,
  paths,
  position,
  total,
  route,
  kind,
  inactive,
  missing,
  throughTarget,
  onClose,
}: ModuleRulesProps) {
  const { t } = useTranslation()
  const id = useId()
  const sheetRef = useRef<HTMLDialogElement>(null)
  const doneRef = useRef<HTMLButtonElement>(null)
  const [copied, setCopied] = useState<'done' | 'failed' | null>(null)
  const groups = builtinRules(module, paths)
  // A layout effect closes the dialog before React detaches it, and the
  // focus goes back to the card's button rather than to the page.
  useLayoutEffect(() => {
    const dialog = sheetRef.current!
    const opener = document.activeElement
    dialog.showModal()
    doneRef.current?.focus()
    return () => {
      dialog.close()
      if (opener instanceof HTMLElement && opener.isConnected)
        opener.focus({ preventScroll: true })
    }
  }, [])
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(null), 1600)
    return () => clearTimeout(timer)
  }, [copied])

  async function copy() {
    try {
      await writeText(groups.flatMap((group) => group.lines).join('\n'))
      setCopied('done')
    } catch {
      setCopied('failed')
    }
  }

  return (
    <dialog
      ref={sheetRef}
      className="sheet rt-rules"
      aria-labelledby={id + '-title'}
      aria-describedby={id + '-text'}
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return
        const rect = event.currentTarget.getBoundingClientRect()
        if (
          event.clientX < rect.left ||
          event.clientX > rect.right ||
          event.clientY < rect.top ||
          event.clientY > rect.bottom
        )
          onClose()
      }}
    >
      <div className="sheet-head">
        {badge}
        <div>
          <h2 id={id + '-title'}>{t('modules.rules.title', { name })}</h2>
          <p id={id + '-text'}>{t('modules.rules.description')}</p>
        </div>
        <button
          className="icon-btn"
          type="button"
          aria-label={t('shared.actions.close')}
          onClick={onClose}
        >
          <ModuleIcon name="close" />
        </button>
      </div>
      <div className="sheet-body">
        <div className="rt-rules-route" data-kind={kind}>
          <span className="rt-rules-label">{t('modules.rules.route')}</span>
          <div className="rt-dest">{route}</div>
          <p>
            {inactive
              ? t('modules.rules.inactive')
              : missing
                ? t('modules.rules.missing')
                : t('modules.rules.active')}
          </p>
        </div>
        <div className={inactive ? 'rt-rules-lines is-idle' : 'rt-rules-lines'}>
          <div className="rt-rules-bar">
            <span className="rt-rules-label">{t('modules.rules.lines')}</span>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => void copy()}
            >
              <ModuleIcon name={copied === 'done' ? 'check' : 'copy'} />
              <span aria-live="polite">
                {copied === 'done'
                  ? t('modules.rules.copied')
                  : copied === 'failed'
                    ? t('modules.rules.copyFailed')
                    : t('modules.rules.copy')}
              </span>
            </button>
          </div>
          {groups.map((group) => (
            <Group key={group.kind} group={group} module={module} />
          ))}
          {throughTarget && !missing && !inactive && (
            <p className="rt-rules-note">{t('modules.rules.guard')}</p>
          )}
          {module.ipCidrs.length > 0 && (
            <p className="rt-rules-note">
              {t('modules.rules.geoip', { name: module.id })}
            </p>
          )}
        </div>
        <p className="rt-rules-order">
          <ModuleIcon name="sort" />
          <span>
            {t('modules.rules.order')}{' '}
            <span className="rt-rules-place">
              {t('modules.rules.place', { position, total })}
            </span>
          </span>
        </p>
      </div>
      <div className="sheet-foot">
        <button
          ref={doneRef}
          className="btn btn-primary"
          type="button"
          onClick={onClose}
        >
          {t('modules.rules.done')}
        </button>
      </div>
    </dialog>
  )
}
