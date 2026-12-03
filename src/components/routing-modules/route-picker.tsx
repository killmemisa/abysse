import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'

import { Flag } from '@/components/orbita/flag'
import {
  OrbitaSelect,
  placePopover,
  type OrbitaSelectOption,
} from '@/components/orbita/orbita-select'
import { useServerMarks, type ServerMarks } from '@/hooks/use-server-marks'
import {
  routeThroughTarget,
  type BuiltinModule,
  type RouteAction,
  type RouteStatus,
  type RoutingModulesView,
  type RoutingTarget,
} from '@/services/routing-modules'

import { ModuleIcon } from './module-icon'
import { targetCountry, targetLabel } from './module-presentation'

type Translate = ReturnType<typeof useTranslation>['t']

/** The node the subscription's main group uses now, as the interface names it. */
export type CurrentNode = { label: string; code: string | null }

const fixedRoutes = [
  { kind: 'direct', icon: 'direct' },
  { kind: 'block', icon: 'ban' },
  { kind: 'subscription', icon: 'reset' },
] as const

const routeLabel = (
  t: Translate,
  kind: (typeof fixedRoutes)[number]['kind'],
) =>
  kind === 'direct'
    ? t('modules.routes.direct')
    : kind === 'block'
      ? t('modules.routes.block')
      : t('modules.routes.subscription')

// Below this height the list between the head, the search and the fixed routes
// would show less than two servers: with less room on either side of its button
// the menu covers the button instead, grown to show about three.
const MENU_MIN = 400
const MENU_GROWN = 460
/** Windows' default double-click time. */
const DOUBLE_CLICK_MS = 500

function actionKey(action: RouteAction) {
  return action.kind === 'target'
    ? JSON.stringify([action.targetKind, action.provider, action.name])
    : action.kind
}

/** The labels of the running subscription; another subscription's servers keep their names. */
function useRunningMarks(view: RoutingModulesView) {
  const marks = useServerMarks()
  return view.active ? marks : undefined
}

function targetGroups(
  t: Translate,
  targets: RoutingTarget[],
  marks: ServerMarks | undefined,
  query = '',
) {
  const groups = new Map<string, RoutingTarget[]>()
  const search = query.trim().toLowerCase()
  for (const target of targets) {
    const group = target.provider
      ? t('modules.picker.provider', { name: target.provider })
      : target.kind === 'group'
        ? t('modules.picker.groups')
        : t('modules.picker.servers')
    const words = `${group} ${target.name} ${targetLabel(target.name, target.provider ? undefined : marks)}`
    if (!words.toLowerCase().includes(search)) continue
    const items = groups.get(group)
    if (items) items.push(target)
    else groups.set(group, [target])
  }
  return Array.from(groups.entries())
}

/** A target's flag, or the icon of its kind when its name declares no country. */
function TargetLead({ target }: { target: RoutingTarget }) {
  const code = targetCountry(target)
  return code ? (
    <Flag code={code} />
  ) : (
    <ModuleIcon name={target.kind === 'group' ? 'grid' : 'globe'} />
  )
}

interface ActionSelectProps {
  action: RouteAction
  view: RoutingModulesView
  onChoose: (next: RouteAction) => void
}

export function ActionSelect({ action, view, onChoose }: ActionSelectProps) {
  const { t } = useTranslation()
  const marks = useRunningMarks(view)
  const targets = view.inventoryError ? [] : view.inventory.targets
  const choices = new Map(
    targets.map((target) => [actionKey(routeThroughTarget(target)), target]),
  )
  const current = actionKey(action)
  const options: OrbitaSelectOption[] = fixedRoutes.map(({ kind, icon }) => ({
    value: kind,
    label: routeLabel(t, kind),
    icon: <ModuleIcon name={icon} />,
  }))
  if (action.kind === 'target' && !choices.has(current))
    options.push({
      value: current,
      label: t('modules.picker.savedTarget', {
        name: targetLabel(action.name, action.provider ? undefined : marks),
      }),
      icon: <ModuleIcon name="alert" />,
      disabled: true,
    })
  for (const [group, items] of targetGroups(t, targets, marks))
    for (const target of items)
      options.push({
        value: actionKey(routeThroughTarget(target)),
        label: targetLabel(target.name, target.provider ? undefined : marks),
        group,
        icon: <TargetLead target={target} />,
      })
  return (
    <OrbitaSelect
      label={t('modules.picker.field')}
      value={current}
      options={options}
      searchPlaceholder={t('modules.picker.search')}
      onChange={(key) => {
        const target = choices.get(key)
        if (target) {
          onChoose(routeThroughTarget(target))
        } else {
          const fixed = fixedRoutes.find(({ kind }) => kind === key)
          if (fixed) onChoose({ kind: fixed.kind })
        }
      }}
    />
  )
}

interface RoutePickerProps extends ActionSelectProps {
  anchor: HTMLButtonElement
  disabled?: boolean
  name: string
  /** A switchable module's «by the subscription's rules» turns it off. */
  builtin?: Pick<BuiltinModule, 'switchable' | 'directByDefault' | 'blocking'>
  status: RouteStatus
  /** Where "by the subscription's rules" leads now, when known. */
  current?: CurrentNode | null
  onClose: () => void
}

export function RoutePicker({
  anchor,
  disabled,
  name,
  builtin,
  action,
  status,
  view,
  current,
  onChoose,
  onClose,
}: RoutePickerProps) {
  const { t } = useTranslation()
  const marks = useRunningMarks(view)
  const menuRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const guardUntilRef = useRef(0)
  const [query, setQuery] = useState('')
  useLayoutEffect(() => {
    const element = menuRef.current!
    element.showPopover()
    function place() {
      element.style.width = `${Math.min(360, window.innerWidth - 24)}px`
      const { natural, room } = placePopover(element, anchor, 180, 500)
      if (natural <= room || room >= MENU_MIN) return
      // Over the whole button, with its head there when the window allows, between
      // the title bar (50) and the foot of the window (10). Hung from its top, the
      // search stays put while a query shortens the list.
      const rect = anchor.getBoundingClientRect()
      const foot = window.innerHeight - 10
      const top = Math.max(
        50,
        Math.min(rect.top - 6, foot - Math.min(natural, MENU_GROWN)),
      )
      Object.assign(element.style, {
        top: `${top}px`,
        bottom: 'auto',
        maxHeight: `${Math.min(500, foot - top)}px`,
      })
      guardUntilRef.current = performance.now() + DOUBLE_CLICK_MS
    }
    // Like the glass selects and native lists it closes when the window resizes
    // or the page under it scrolls: following its button, it flipped sides.
    const opened = anchor.getBoundingClientRect()
    const openedSize = [window.innerWidth, window.innerHeight]
    function close(event: Event) {
      if (event.target instanceof Node && element.contains(event.target)) return
      // A scroll or resize already on its way when the menu opened (the click's own
      // scroll into view, the end of a resize) leaves the button where it was.
      const now = anchor.getBoundingClientRect()
      const moved =
        Math.abs(now.top - opened.top) > 1 ||
        Math.abs(now.left - opened.left) > 1 ||
        window.innerWidth !== openedSize[0] ||
        window.innerHeight !== openedSize[1]
      if (moved && element.matches(':popover-open')) element.hidePopover()
    }
    // The wheel over the menu moves only the menu's own list, never the page.
    function wheel(event: WheelEvent) {
      for (
        let node = event.target instanceof Element ? event.target : null;
        node && node !== element.parentElement;
        node = node.parentElement
      ) {
        const max = node.scrollHeight - node.clientHeight
        if (max < 1 || !/auto|scroll/.test(getComputedStyle(node).overflowY))
          continue
        if (
          (event.deltaY < 0 && node.scrollTop > 0) ||
          (event.deltaY > 0 && node.scrollTop < max - 1)
        )
          return
        break
      }
      event.preventDefault()
    }
    place()
    window.addEventListener('resize', close)
    document.addEventListener('scroll', close, true)
    element.addEventListener('wheel', wheel, { passive: false })
    // Focus must not scroll the page: that would close the menu at once.
    if (searchRef.current && !searchRef.current.disabled)
      searchRef.current.focus({ preventScroll: true })
    else
      element
        .querySelector<HTMLButtonElement>('button')
        ?.focus({ preventScroll: true })
    // Opens on the current choice, like the mockup.
    const list = element.querySelector<HTMLElement>('.rt-menu-list')
    const checked = list?.querySelector<HTMLElement>('[aria-checked="true"]')
    if (list && checked) {
      const box = list.getBoundingClientRect()
      const row = checked.getBoundingClientRect()
      list.scrollTop +=
        row.top - box.top - list.clientHeight / 2 + row.height / 2
    }
    return () => {
      window.removeEventListener('resize', close)
      document.removeEventListener('scroll', close, true)
      element.removeEventListener('wheel', wheel)
    }
  }, [anchor])

  const groups = targetGroups(
    t,
    view.inventoryError ? [] : view.inventory.targets,
    marks,
    query,
  )
  function keyboard(event: KeyboardEvent<HTMLDivElement>) {
    const options = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>('button'),
    )
    const index = options.findIndex(
      (option) => option === document.activeElement,
    )
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const next =
        event.key === 'ArrowDown'
          ? Math.min(index + 1, options.length - 1)
          : index - 1
      if (next < 0 && searchRef.current && !searchRef.current.disabled)
        searchRef.current.focus()
      else options[Math.max(next, 0)]?.focus()
    } else if (event.key === 'Enter' && event.target === searchRef.current) {
      event.preventDefault()
      event.currentTarget
        .querySelector<HTMLButtonElement>('.rt-menu-list button')
        ?.click()
    }
  }
  function choose(next: RouteAction, clicks: number) {
    if (disabled) return
    // Opened over its own button, the menu takes the second click of a double
    // click on an option: that click chooses nothing.
    if (clicks > 0 && performance.now() < guardUntilRef.current) return
    anchor.focus({ preventScroll: true })
    onChoose(next)
  }
  const title = t('modules.picker.title', { name })
  const fixedNote = (kind: (typeof fixedRoutes)[number]['kind']) =>
    kind === 'direct'
      ? builtin?.directByDefault && !builtin.blocking
        ? t('modules.routes.directDefaultNote')
        : t('modules.routes.directNote')
      : kind === 'block'
        ? t('modules.routes.blockNote', { name })
        : builtin?.switchable
          ? t('modules.routes.subscriptionOffNote')
          : current
            ? t('modules.routes.subscriptionNoteNow', { node: current.label })
            : t('modules.routes.subscriptionNote')
  return (
    <div
      ref={menuRef}
      className="rt-menu glass"
      role="dialog"
      aria-label={title}
      popover="auto"
      style={{
        position: 'fixed',
        inset: 'auto',
        margin: 0,
        overflow: 'visible',
      }}
      onToggle={(event) => {
        if (event.newState === 'closed') onClose()
      }}
      onKeyDown={keyboard}
    >
      <div className="rt-menu-body">
        <div className="rt-menu-head">
          <strong>{title}</strong>
          <small>{t('modules.picker.subtitle')}</small>
          {disabled && (
            <p role="status" className="rt-menu-note">
              {t('modules.picker.wait')}
            </p>
          )}
          {!disabled &&
            !view.inventoryError &&
            status !== 'ready' &&
            action.kind === 'target' && (
              <p className="rt-menu-note">
                <ModuleIcon name="alert" />
                {status === 'missing'
                  ? t('modules.picker.missing', {
                      name: targetLabel(action.name, action.provider ? undefined : marks),
                    })
                  : t('modules.picker.unavailable', {
                      name: targetLabel(action.name, action.provider ? undefined : marks),
                    })}
              </p>
            )}
        </div>
        <label className="search">
          <ModuleIcon name="search" />
          <input
            type="search"
            ref={searchRef}
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
            placeholder={t('modules.picker.search')}
            aria-label={t('modules.picker.searchLabel')}
            disabled={!!view.inventoryError}
          />
        </label>
        <div
          className="rt-menu-list"
          role="menu"
          aria-label={t('modules.picker.listLabel')}
        >
          {groups.map(([label, items]) => (
            <div key={label} role="group" aria-label={label}>
              <div className="rt-menu-label">{label}</div>
              {items.map((target) => {
                const next = routeThroughTarget(target)
                const key = actionKey(next)
                const label = targetLabel(
                  target.name,
                  target.provider ? undefined : marks,
                )
                const note = target.provider
                  ? t('modules.picker.provider', { name: target.provider })
                  : target.kind === 'group'
                    ? t('modules.picker.groupNote')
                    : t('modules.picker.serverNote')
                return (
                  <button
                    type="button"
                    className="rt-opt"
                    key={key}
                    disabled={disabled}
                    role="menuitemradio"
                    aria-checked={actionKey(action) === key}
                    title={label}
                    onClick={(event) => choose(next, event.detail)}
                  >
                    <span className="rt-opt-ic" aria-hidden="true">
                      <TargetLead target={target} />
                    </span>
                    <span className="rt-opt-copy">
                      <strong>{label}</strong>
                      <small>{note}</small>
                    </span>
                    <ModuleIcon name="check" className="rt-check" />
                  </button>
                )
              })}
            </div>
          ))}
          {!groups.length && (
            <div className="rt-menu-empty">
              {view.inventoryError
                ? t('modules.picker.listUnavailable')
                : query
                  ? t('modules.picker.nothingFound')
                  : t('modules.picker.noTargets')}
            </div>
          )}
        </div>
        <div
          className="rt-menu-foot"
          role="menu"
          aria-label={t('modules.picker.otherRoutes')}
        >
          {fixedRoutes.map(({ kind, icon }) => (
            <button
              key={kind}
              type="button"
              className={`rt-opt rt-opt-${kind}`}
              disabled={disabled}
              role="menuitemradio"
              aria-checked={action.kind === kind}
              onClick={(event) => choose({ kind }, event.detail)}
            >
              <span className="rt-opt-ic">
                <ModuleIcon name={icon} />
              </span>
              <span className="rt-opt-copy">
                <strong>{routeLabel(t, kind)}</strong>
                <small>{fixedNote(kind)}</small>
              </span>
              <ModuleIcon name="check" className="rt-check" />
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
