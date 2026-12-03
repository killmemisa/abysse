import { type CSSProperties, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ServiceIcon } from '@/components/connection/service-icon'
import { Flag } from '@/components/orbita/flag'
import { Segmented } from '@/components/orbita/segmented'
import { ProviderMark } from '@/components/shared/provider-mark'
import type { ProviderMarkState } from '@/hooks/use-provider-settings'
import { useRuBrowsers } from '@/hooks/use-ru-browsers'
import { useServerMarks } from '@/hooks/use-server-marks'
import {
  createCustomRoutingModule,
  type CustomModule,
  type RouteAction,
  type RoutingModule,
  type RoutingModulesView,
} from '@/services/routing-modules'

import { BrowserNotes, BrowserPicker } from './browser-choice'
import { CustomEditor } from './custom-editor'
import { ModuleIcon } from './module-icon'
import {
  RU_BROWSER,
  browserIcon,
  moduleInfo,
  routeInfo,
  targetStatus,
} from './module-presentation'
import { ModuleRules } from './module-rules'
import { ModulesOrder } from './modules-order'
import './modules.css'
import { type CurrentNode, RoutePicker } from './route-picker'

type PanelProps = {
  view: RoutingModulesView
  modules: RoutingModule[]
  dirtyIds: ReadonlySet<string>
  errors: Readonly<Record<string, string>>
  disabled: boolean
  allowOpenEditorSubmit?: boolean
  /** Where the subscription's rules send ordinary traffic now, when known. */
  current?: CurrentNode | null
  /** Routes the active subscription set, by module, and the way to bring them back. */
  provider?: {
    marks: Readonly<Record<string, ProviderMarkState>>
    onReset: (id: string) => void
  }
  onChange: (
    modules: RoutingModule[],
    editId: string,
    originalView: RoutingModulesView,
  ) => void
}

type Editor = {
  view: RoutingModulesView
  modules: RoutingModule[]
} & (
  | { type: 'route'; row: RoutingModule; anchor: HTMLButtonElement }
  | { type: 'custom'; row: RoutingModule | null }
  | { type: 'rules'; row: RoutingModule }
)

const NODE_MARK = '\u0000'

/** A translated line with a flag right before the node name, wherever the language puts it. */
function nodeLine(template: string, node: CurrentNode) {
  const [before, after = ''] = template.split(NODE_MARK)
  return (
    <>
      {before}
      {node.code && <Flag code={node.code} />}
      {node.label}
      {after}
    </>
  )
}

const CARD_FADE_MS = 280
const CARD_STEP_MS = 30

/**
 * On the way into the page the cards fade in one after another (--k), each card
 * itself: a fading grid would change what their glass blurs until it is over.
 * Started here rather than by CSS under [data-entering], a fade runs to its end
 * when the cards come late and the attribute goes mid-fade.
 */
function enterCards(grid: HTMLDivElement | null) {
  if (
    !grid?.closest('[data-entering]') ||
    matchMedia('(prefers-reduced-motion: reduce)').matches ||
    grid.closest('.reduce-motion')
  )
    return
  const easing =
    getComputedStyle(grid).getPropertyValue('--ease-out').trim() ||
    'cubic-bezier(.16, 1, .3, 1)'
  for (const card of grid.children)
    card.animate(
      { opacity: [0, 1] },
      {
        duration: CARD_FADE_MS,
        delay:
          (Number(getComputedStyle(card).getPropertyValue('--k')) || 0) *
          CARD_STEP_MS,
        easing,
        fill: 'backwards',
      },
    )
}

export function ModulesPanel({
  view,
  modules,
  dirtyIds,
  errors,
  disabled,
  allowOpenEditorSubmit = false,
  current,
  provider,
  onChange,
}: PanelProps) {
  const { t } = useTranslation()
  const [ordering, setOrdering] = useState(false)
  const [editor, setEditor] = useState<Editor | null>(null)
  const { ruBrowsers, chooseRuBrowser, refreshRuBrowsers } = useRuBrowsers()
  const marks = useServerMarks()

  function saveCustom(custom: CustomModule, action: RouteAction) {
    if (editor?.type !== 'custom') return
    const row = editor.row
    const updated = row
      ? { ...row, custom, action }
      : createCustomRoutingModule(custom, action)
    const next = row
      ? editor.modules.map((item) => (item.id === row.id ? updated : item))
      : [...editor.modules, updated]
    onChange(next, updated.id, editor.view)
    setEditor(null)
  }

  // The service's picture from the collection Connections uses; the letters stay as
  // the fallback for a module without one.
  function badgeOf(row: RoutingModule) {
    const info = moduleInfo(row, view.catalog)
    const { mark, hue } = info
    // The browser card shows the browser it sends past the VPN.
    const icon =
      row.id === RU_BROWSER ? browserIcon(ruBrowsers?.chosen) : info.icon
    return (
      <span
        className={`svc-mark${row.custom ? ' is-own' : ''}${icon ? ' has-icon' : ''}`}
        style={{ '--h': hue } as CSSProperties}
        aria-hidden="true"
      >
        <ServiceIcon name={icon} fallback={mark} />
      </span>
    )
  }

  /**
   * The route as the trigger shows it: always one title line and one note
   * line, so every trigger has the same height at any width.
   */
  function routeFace(row: RoutingModule) {
    const status = targetStatus(row, view)
    const route = routeInfo(row.action, status, view.active ? marks : undefined)
    // "By the subscription's rules" says where that leads now, when known.
    const now = route.kind === 'subscription' ? current : null
    const noteText = now
      ? t('modules.routes.now', { node: now.label })
      : route.note
    const said = now
      ? t('modules.routes.routeNow', { route: route.title, node: now.label })
      : route.title
    const face = (
      <>
        {route.code ? (
          <Flag code={route.code} />
        ) : (
          <span className="rt-dest-icon">
            <ModuleIcon name={route.icon} />
          </span>
        )}
        <span className="rt-dest-copy" title={`${route.title} · ${noteText}`}>
          <strong>{route.title}</strong>
          <small>
            {now
              ? nodeLine(t('modules.routes.now', { node: NODE_MARK }), now)
              : route.note}
          </small>
        </span>
      </>
    )
    return { status, route, said, face }
  }

  function card(row: RoutingModule) {
    const { name, category, conditions } = moduleInfo(row, view.catalog)
    // A switchable built-in module is off while the subscription's rules decide.
    const enabled = row.custom
      ? row.custom.enabled
      : view.catalog.find((item) => item.id === row.id)?.switchable
        ? row.action.kind !== 'subscription'
        : null
    const off = enabled === false
    function setEnabled(value: boolean) {
      onChange(
        modules.map((item) =>
          item.id !== row.id
            ? item
            : item.custom
              ? { ...item, custom: { ...item.custom, enabled: value } }
              : {
                  ...item,
                  action: value
                    ? builtinOf(item)?.blocking
                      ? { kind: 'block' }
                      : { kind: 'direct' }
                    : { kind: 'subscription' },
                },
        ),
        row.id,
        view,
      )
    }
    const { status, route, said, face } = routeFace(row)
    const badge = badgeOf(row)
    const error = errors[row.id] && (
      <p role="alert" className="rt-card-error">
        {errors[row.id]}
      </p>
    )
    function openRoute(anchor: HTMLButtonElement) {
      setEditor({ type: 'route', row, anchor, modules, view })
    }
    return (
      <article
        key={row.id}
        className={`rt-card glass${dirtyIds.has(row.id) ? ' is-dirty' : ''}${off ? ' is-off' : ''}`}
        data-service={row.id}
        data-kind={route.kind}
        aria-label={name}
      >
        <header className="rt-card-head">
          {badge}
          <span className="svc-copy">
            <strong title={name}>{name}</strong>
            <small title={conditions}>{category}</small>
          </span>
          {dirtyIds.has(row.id) ? (
            <span className="chip chip-accent">
              {t('modules.panel.changed')}
            </span>
          ) : (
            provider && (
              <ProviderMark
                state={provider.marks[row.id] ?? null}
                disabled={disabled}
                onReset={() => provider.onReset(row.id)}
              />
            )
          )}
          {row.custom ? (
            <button
              type="button"
              className="icon-btn rt-card-act"
              disabled={disabled}
              aria-label={t('modules.panel.edit', { name })}
              onClick={() => setEditor({ type: 'custom', row, modules, view })}
            >
              <ModuleIcon name="edit" />
            </button>
          ) : (
            <button
              type="button"
              className="icon-btn rt-card-act"
              aria-label={t('modules.rules.open', { name })}
              aria-haspopup="dialog"
              title={t('modules.rules.tooltip')}
              onClick={() => setEditor({ type: 'rules', row, modules, view })}
            >
              <ModuleIcon name="info" />
            </button>
          )}
        </header>
        <button
          type="button"
          className="rt-dest"
          disabled={disabled || off}
          aria-label={t('modules.panel.destination', {
            name,
            route: said,
          })}
          aria-haspopup="dialog"
          aria-expanded={editor?.type === 'route' && editor.row.id === row.id}
          onClick={(event) => openRoute(event.currentTarget)}
        >
          {face}
          <ModuleIcon name="chevron-down" className="rt-chev" />
        </button>
        {status === 'missing' && !off && (
          <>
            <p className="rt-warn">
              <ModuleIcon name="alert" />
              <span>{t('modules.panel.missingWarn')}</span>
            </p>
            <button
              type="button"
              className="btn btn-primary btn-sm rt-choose"
              disabled={disabled}
              onClick={(event) => openRoute(event.currentTarget)}
            >
              {t('modules.panel.chooseReplacement')}
            </button>
          </>
        )}
        {status === 'unavailable' && (
          <p className="rt-warn">
            <ModuleIcon name="info" />
            <span>{t('modules.panel.unknownWarn')}</span>
          </p>
        )}
        {row.id === RU_BROWSER && ruBrowsers && (
          <BrowserNotes view={ruBrowsers} />
        )}
        {row.id === 'yandex-telemetry' && (
          <p className="rt-off">{t('modules.telemetry.note')}</p>
        )}
        {off && <p className="rt-off">{t('modules.panel.offNote')}</p>}
        {enabled !== null && (
          <div className="rt-own-foot">
            {row.id === RU_BROWSER && ruBrowsers ? (
              <BrowserPicker
                view={ruBrowsers}
                disabled={disabled}
                onChoose={(id) => void chooseRuBrowser(id)}
                onOpen={refreshRuBrowsers}
              />
            ) : (
              <small title={conditions}>{conditions}</small>
            )}
            <label className="switch">
              <input
                type="checkbox"
                disabled={disabled}
                checked={enabled}
                aria-label={t('modules.panel.enable', { name })}
                onChange={(event) => setEnabled(event.target.checked)}
              />
              <span />
            </label>
          </div>
        )}
        {error}
      </article>
    )
  }

  const builtinOf = (row: RoutingModule) =>
    row.custom ? undefined : view.catalog.find((item) => item.id === row.id)
  const catalogIndex = (row: RoutingModule) =>
    view.catalog.findIndex((item) => item.id === row.id)
  // Russian cards on top in catalog order, then the other services, then the user's own.
  const groups = [
    {
      key: 'russia',
      title: t('modules.panel.groups.russia'),
      rows: modules
        .filter((row) => builtinOf(row)?.forRussia)
        .sort((a, b) => catalogIndex(a) - catalogIndex(b)),
    },
    {
      key: 'services',
      title: t('modules.panel.groups.services'),
      rows: modules.filter((row) => !row.custom && !builtinOf(row)?.forRussia),
    },
    {
      key: 'own',
      title: t('modules.panel.groups.own'),
      rows: modules.filter((row) => row.custom),
    },
  ].filter((group) => group.rows.length > 0)

  const rulesRow =
    editor?.type === 'rules'
      ? modules.find((row) => row.id === editor.row.id)
      : undefined
  const rulesModule =
    rulesRow && view.catalog.find((entry) => entry.id === rulesRow.id)
  const rulesFace = rulesRow && routeFace(rulesRow)

  return (
    <>
      <div className="rt-tools">
        <Segmented
          className="rt-tabs"
          label={t('modules.page.title')}
          value={ordering ? 'order' : 'cards'}
          options={[
            { value: 'cards', label: t('modules.panel.cards') },
            { value: 'order', label: t('modules.panel.order') },
          ]}
          onChange={(tab) => setOrdering(tab === 'order')}
        />
        {!ordering && (
          <span className="rt-tools-hint">
            <ModuleIcon name="sort" />
            <span>{t('modules.panel.hint')}</span>
          </span>
        )}
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          disabled={disabled || ordering}
          onClick={() =>
            setEditor({ type: 'custom', row: null, modules, view })
          }
        >
          <ModuleIcon name="plus" />
          {t('modules.panel.addOwn')}
        </button>
      </div>
      {ordering ? (
        <ModulesOrder
          order={view.inventory}
          modules={modules}
          disabled={disabled}
          face={(row) => ({
            badge: badgeOf(row),
            name: moduleInfo(row, view.catalog).name,
            route: routeFace(row).route.title,
            routeKind: routeFace(row).route.kind,
          })}
          onChange={(next, id) => onChange(next, id, view)}
        />
      ) : (
        <div className="rt-groups" aria-label={t('modules.page.title')}>
          {groups.map((group) => (
            <section
              key={group.key}
              className="rt-group"
              data-group={group.key}
              aria-label={group.title}
            >
              <h3 className="rt-group-title">{group.title}</h3>
              <div className="rt-grid" ref={enterCards} data-own-reveal>
                {group.rows.map(card)}
              </div>
            </section>
          ))}
        </div>
      )}
      {editor?.type === 'route' && (
        <RoutePicker
          disabled={disabled && !allowOpenEditorSubmit}
          anchor={editor.anchor}
          name={moduleInfo(editor.row, editor.view.catalog).name}
          builtin={
            editor.row.custom
              ? undefined
              : editor.view.catalog.find((item) => item.id === editor.row.id)
          }
          action={editor.row.action}
          status={targetStatus(editor.row, view)}
          view={view}
          current={current}
          onClose={() => setEditor(null)}
          onChoose={(action) => {
            onChange(
              editor.modules.map((item) =>
                item.id === editor.row.id ? { ...item, action } : item,
              ),
              editor.row.id,
              editor.view,
            )
            setEditor(null)
          }}
        />
      )}
      {editor?.type === 'custom' && (
        <CustomEditor
          disabled={disabled && !allowOpenEditorSubmit}
          original={editor.row?.custom ?? null}
          action={editor.row?.action ?? { kind: 'subscription' }}
          view={view}
          onSubmit={saveCustom}
          onDelete={
            editor.row
              ? () => {
                  const id = editor.row!.id
                  onChange(
                    editor.modules.filter((item) => item.id !== id),
                    id,
                    editor.view,
                  )
                  setEditor(null)
                }
              : undefined
          }
          onClose={() => setEditor(null)}
        />
      )}
      {rulesRow && rulesModule && rulesFace && (
        <ModuleRules
          name={moduleInfo(rulesRow, view.catalog).name}
          badge={badgeOf(rulesRow)}
          module={rulesModule}
          paths={rulesRow.id === RU_BROWSER ? ruBrowsers?.patterns : undefined}
          position={modules.indexOf(rulesRow) + 1}
          total={modules.length}
          route={rulesFace.face}
          kind={rulesFace.route.kind}
          inactive={rulesFace.route.kind === 'subscription'}
          missing={rulesFace.status === 'missing'}
          throughTarget={rulesRow.action.kind === 'target'}
          onClose={() => setEditor(null)}
        />
      )}
    </>
  )
}
