import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useBlocker } from 'react-router'

import {
  currentServerName,
  primaryServerGroup,
  serverGroups,
} from '@/components/abysse/server-model'
import { useToolText } from '@/components/home/tool-format'
import { declaredCountry, localeOf } from '@/components/orbita/countries'
import { Flag } from '@/components/orbita/flag'
import { OrbitaSelect } from '@/components/orbita/orbita-select'
import { ModuleIcon } from '@/components/routing-modules/module-icon'
import { targetLabel } from '@/components/routing-modules/module-presentation'
import { ModulesPanel } from '@/components/routing-modules/modules-panel'
import type { CurrentNode } from '@/components/routing-modules/route-picker'
import { useProfiles } from '@/hooks/use-profiles'
import {
  providerMark,
  sameRoute,
  useProviderSettings,
} from '@/hooks/use-provider-settings'
import { useRoutingModules } from '@/hooks/use-routing-modules'
import { useServerMarks, type ServerMarks } from '@/hooks/use-server-marks'
import { useProxiesData } from '@/providers/app-data-context'
import { errorDetail } from '@/services/notice-service'
import { setCacheData } from '@/services/query-client'
import {
  revalidateRoutingModules,
  routingModulesQueryKey,
  saveRoutingModules,
  type RoutingModule,
  type RoutingModulesView,
} from '@/services/routing-modules'

import {
  useModuleDrafts,
  type ModuleDraft,
} from './_layout/module-draft-context'
import { changedModuleIds, reconcileModules } from './modules-reconcile'

type Profile = IProfileItem & { uid: string }
type Translate = ReturnType<typeof useTranslation>['t']

function PageHeader({ saved }: { saved?: boolean }) {
  const { t } = useTranslation()
  return (
    <header className="page-head">
      <div>
        <h2>{t('modules.page.title')}</h2>
        <p>{t('modules.page.description')}</p>
      </div>
      {/* Without a subscription there is nothing to save. */}
      {saved !== undefined && (
        <div className="head-actions">
          <span className="rt-status" role="status">
            {saved ? t('modules.page.saved') : ''}
          </span>
        </div>
      )}
    </header>
  )
}

/**
 * Saving and discarding, shown at the foot of the scrolling page while there
 * are changes, wherever the list is scrolled to. It keeps its place in the
 * flow when hidden, so showing it moves nothing and it never covers the last
 * cards.
 */
function SaveBar({
  dirty,
  pending,
  canSave,
  onSave,
  onDiscard,
}: {
  dirty: boolean
  pending: boolean
  canSave: boolean
  onSave: () => void
  onDiscard: () => void
}) {
  const { t } = useTranslation()
  return (
    <div
      className={dirty ? 'rt-savebar is-shown' : 'rt-savebar'}
      inert={!dirty}
    >
      <div className="rt-savebar-panel glass">
        <span id="rt-status" className="rt-status is-dirty" role="status">
          {dirty
            ? pending
              ? t('modules.page.saving')
              : t('modules.page.dirty')
            : ''}
        </span>
        <button
          type="button"
          id="rt-discard"
          className="btn btn-ghost"
          disabled={!dirty || pending}
          onClick={onDiscard}
        >
          {t('modules.page.discard')}
        </button>
        <button
          type="button"
          id="rt-save"
          className="btn btn-primary"
          disabled={!canSave}
          onClick={onSave}
        >
          <ModuleIcon name="check" />
          {t('modules.page.save')}
        </button>
      </div>
    </div>
  )
}

function Notice({
  children,
  info = false,
  action,
}: {
  children: ReactNode
  info?: boolean
  action?: ReactNode
}) {
  return (
    <div
      className={info ? 'rt-alert-item is-info' : 'rt-alert-item'}
      role={info ? 'status' : 'alert'}
    >
      <ModuleIcon name={info ? 'info' : 'alert'} />
      <p>{children}</p>
      {action}
    </div>
  )
}

function subscriptionHost(url: string | null | undefined) {
  try {
    return new URL(url ?? '').host || undefined
  } catch {
    return undefined
  }
}

/**
 * The node the subscription's main group uses now. Known only for the
 * subscription in use and in the Rules mode, where that group carries the
 * traffic no module claims.
 */
function useCurrentNode(view?: RoutingModulesView): CurrentNode | null {
  const { proxyView } = useProxiesData()
  const { route } = useToolText()
  if (!view?.active || view.inventoryError || !view.inventory.ruleMode)
    return null
  if (!proxyView) return null
  const name = currentServerName(
    proxyView,
    primaryServerGroup(serverGroups(proxyView, 'rule')),
  )
  return name ? { label: route(name), code: declaredCountry(name) } : null
}

function ProfileBar({
  profiles,
  selected,
  current,
  view,
  node,
}: {
  profiles: Profile[]
  selected: Profile
  current?: string | null
  view?: RoutingModulesView
  node: CurrentNode | null
}) {
  const { t } = useTranslation()
  const { select } = useModuleDrafts()
  const targets = view?.inventory.targets ?? []
  const groups = targets.filter((item) => item.kind === 'group').length
  return (
    <div className="rt-bar glass" id="rt-bar">
      <OrbitaSelect
        id="rt-sub"
        label={t('modules.bar.subscription')}
        triggerClassName="rt-sub"
        title={t('shared.subscriptionPicker.title')}
        hint={t('shared.subscriptionPicker.hint')}
        menuWidth={320}
        value={selected.uid}
        options={profiles.map((p) => ({
          value: p.uid,
          label: p.name || p.uid,
          icon: <ModuleIcon name="layers" />,
          note:
            p.uid === current
              ? t('profiles.components.orbitaCard.active')
              : p.type === 'local'
                ? t('profiles.page.abysse.local')
                : subscriptionHost(p.url),
        }))}
        onChange={select}
      >
        <span className="rt-sub-icon">
          <ModuleIcon name="layers" />
        </span>
        <span className="rt-sub-copy">
          <small>{t('modules.bar.subscription')}</small>
          <strong>{selected.name || selected.uid}</strong>
        </span>
        {view?.active && (
          <span className="chip chip-ok">{t('modules.bar.inUse')}</span>
        )}
        <ModuleIcon name="chevron-down" className="rt-chev" />
      </OrbitaSelect>
      {view && !view.inventoryError && (
        <>
          <span className="rt-meta">
            {t('modules.bar.counts', {
              servers: targets.length - groups,
              groups,
            })}
          </span>
          <div className="rt-main">
            {node?.code ? (
              <Flag code={node.code} />
            ) : (
              <span className="rt-dest-icon">
                <ModuleIcon name="layers" />
              </span>
            )}
            <span className="rt-main-copy">
              <small>{t('modules.bar.mainTraffic')}</small>
              <strong title={node?.label}>
                {node
                  ? node.label
                  : view.inventory.ruleMode
                    ? t('modules.bar.byRules')
                    : t('modules.bar.byProfileMode')}
              </strong>
            </span>
          </div>
        </>
      )}
    </div>
  )
}

function moduleName(
  id: string,
  view: RoutingModulesView,
  rows: RoutingModule[],
) {
  return (
    rows.find((row) => row.id === id)?.custom?.name ??
    view.catalog.find((entry) => entry.id === id)?.name ??
    id
  )
}

function describeRow(
  t: Translate,
  id: string,
  rows: RoutingModule[],
  marks: ServerMarks | undefined,
) {
  const index = rows.findIndex((item) => item.id === id)
  if (index < 0) return t('modules.conflict.missing')
  const { action, custom } = rows[index]
  const destination =
    action.kind === 'target'
      ? [
          action.targetKind === 'group'
            ? t('modules.conflict.group')
            : t('modules.conflict.server'),
          targetLabel(action.name, action.provider ? undefined : marks),
          action.provider,
        ]
          .filter(Boolean)
          .join(' · ')
      : {
          subscription: t('modules.routes.subscription'),
          direct: t('modules.routes.direct'),
          block: t('modules.routes.block'),
        }[action.kind]
  const details = [
    t('modules.conflict.position', { n: index + 1 }),
    destination,
  ]
  if (custom) {
    details.push(
      custom.name,
      custom.enabled ? t('modules.state.on') : t('modules.state.off'),
    )
    if (custom.domains.length)
      details.push(
        t('modules.conflict.domains', { list: custom.domains.join(', ') }),
      )
    if (custom.domainSuffixes.length)
      details.push(
        t('modules.conflict.suffixes', {
          list: custom.domainSuffixes.join(', '),
        }),
      )
    if (custom.processes.length)
      details.push(
        t('modules.conflict.processes', { list: custom.processes.join(', ') }),
      )
  }
  return details.join(' · ')
}

/**
 * Saves one subscription's draft for the page's Save button and for the
 * question on leaving alike; resolves to whether the edits now apply.
 */
async function saveDraft(
  uid: string,
  draft: ModuleDraft,
  update: (uid: string, value: ModuleDraft | null) => void,
  t: Translate,
) {
  update(uid, { ...draft, pending: true, error: undefined })
  try {
    const saved = await saveRoutingModules(draft.original, draft.modules)
    await setCacheData<RoutingModulesView>(
      routingModulesQueryKey(uid),
      (current) =>
        current && current.settings.revision >= saved.settings.revision
          ? current
          : saved,
    )
    update(uid, null)
    return true
  } catch (error) {
    const stale =
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      error.code === 'ROUTING_MODULES_STALE'
    update(uid, {
      ...draft,
      pending: false,
      stale,
      error:
        errorDetail(
          typeof error === 'object' && error !== null && 'detail' in error
            ? error.detail
            : error,
        ) || t('modules.page.saveFailed'),
    })
    // A late apply failure may already have advanced the persisted revision.
    await revalidateRoutingModules(uid)
    return false
  }
}

function ProfileModules({
  profiles,
  selected,
  current,
}: {
  profiles: Profile[]
  selected: Profile
  current?: string | null
}) {
  const { t } = useTranslation()
  const uid = selected.uid
  const [editorEpoch, setEditorEpoch] = useState(0)
  const { drafts, update } = useModuleDrafts()
  const query = useRoutingModules(uid)
  const view = query.data?.profileUid === uid ? query.data : undefined
  const node = useCurrentNode(view)
  const runningMarks = useServerMarks()
  // Another subscription's servers keep their names: labels belong to the running one.
  const serverMarks = view?.active ? runningMarks : undefined
  const draft = drafts.get(uid)
  const { providerSettings, resetProviderSetting } = useProviderSettings()
  // The subscription's routes come back only into saved settings, never under a draft.
  const provider =
    view && uid === current && !draft
      ? {
          marks: Object.fromEntries(
            view.settings.modules.map((row) => [
              row.id,
              providerMark(
                providerSettings,
                (values) => values.modules?.[row.id],
                row.action,
                sameRoute,
              ),
            ]),
          ),
          onReset: (id: string) => void resetProviderSetting(`module:${id}`),
        }
      : undefined
  const original = draft?.original ?? view
  const rows = draft?.modules ?? view?.settings.modules ?? []
  const dirtyIds = draft
    ? changedModuleIds(draft.original.settings.modules, rows)
    : new Set<string>()
  const changedRevision =
    !!draft &&
    !!view &&
    draft.original.settings.revision !== view.settings.revision
  const conflict = !draft?.pending && (draft?.stale || changedRevision)
  const retry = () => {
    void query.refetch()
  }
  const retryButton = (
    <button type="button" onClick={retry}>
      {t('modules.notices.reread')}
    </button>
  )

  function change(
    next: RoutingModule[],
    _editId: string,
    opened: RoutingModulesView,
  ) {
    if (draft?.pending || opened.profileUid !== uid) return
    if (draft && opened.settings.revision !== draft.original.settings.revision)
      return
    const base = draft?.original ?? opened
    update(
      uid,
      changedModuleIds(base.settings.modules, next).size
        ? { original: base, modules: next }
        : null,
    )
  }

  async function save() {
    if (!draft || draft.pending || conflict || !view || query.error) return
    if (await saveDraft(uid, draft, update, t)) setEditorEpoch((n) => n + 1)
  }

  function reconcile() {
    if (!view || !draft || !changedRevision || query.error) return
    const next = reconcileModules(
      draft.original.settings.modules,
      rows,
      view.settings.modules,
    )
    update(
      uid,
      changedModuleIds(view.settings.modules, next).size
        ? { original: view, modules: next }
        : null,
    )
    setEditorEpoch((n) => n + 1)
  }

  function discard() {
    update(uid, null)
    setEditorEpoch((n) => n + 1)
  }

  const errors: Record<string, string> = {}
  if (draft?.error) {
    for (const id of dirtyIds) errors[id] = draft.error
  }
  const removed = [...dirtyIds].filter(
    (id) => !rows.some((row) => row.id === id),
  )

  return (
    <>
      <PageHeader saved={!draft && !!view && !query.error} />
      <ProfileBar
        profiles={profiles}
        selected={selected}
        current={current}
        view={view}
        node={node}
      />
      <div id="rt-alert" className="rt-alert" aria-live="polite">
        {query.error && (
          <Notice action={retryButton}>
            {t('modules.notices.readFailed', {
              detail: errorDetail(query.error),
            })}
          </Notice>
        )}
        {!view && !query.error && (
          <Notice info>{t('modules.notices.loading')}</Notice>
        )}
        {view?.inventoryError && (
          <Notice action={retryButton}>
            <strong>{t('modules.notices.inventoryFailed')}</strong>{' '}
            {view.inventoryError}
          </Notice>
        )}
        {view?.applyError && (
          <Notice>
            <strong>{t('modules.notices.applyFailed')}</strong>{' '}
            {view.applyError}
          </Notice>
        )}
        {view && !view.active && (
          <Notice info>{t('modules.notices.inactive')}</Notice>
        )}
        {view && !view.inventoryError && !view.inventory.ruleMode && (
          <Notice info>{t('modules.notices.ruleMode')}</Notice>
        )}
        {view && !view.inventoryError && !view.inventory.complete && (
          <Notice info action={retryButton}>
            {t('modules.notices.incomplete')}
          </Notice>
        )}
        {draft?.error && removed.length > 0 && original && (
          <Notice>
            {t('modules.notices.deleteFailed', {
              names: removed
                .map((id) =>
                  moduleName(id, original, original.settings.modules),
                )
                .join(', '),
              error: draft.error,
            })}
          </Notice>
        )}
        {conflict && draft && (
          <div className="rt-conflict" role="alert">
            <Notice action={retryButton}>
              <strong>{t('modules.conflict.title')}</strong>{' '}
              {t('modules.conflict.hint')}
            </Notice>
            {view && changedRevision && !query.error && (
              <>
                <ul>
                  {[...dirtyIds].map((id) => (
                    <li key={id}>
                      <strong>
                        {moduleName(id, view, [
                          ...rows,
                          ...draft.original.settings.modules,
                        ])}
                      </strong>
                      <div>
                        {t('modules.conflict.theirs', {
                          details: describeRow(
                            t,
                            id,
                            view.settings.modules,
                            serverMarks,
                          ),
                        })}
                      </div>
                      <div>
                        {t('modules.conflict.mine', {
                          details: describeRow(t, id, rows, serverMarks),
                        })}
                      </div>
                    </li>
                  ))}
                </ul>
                <div className="head-actions">
                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={discard}
                  >
                    {t('modules.conflict.acceptTheirs')}
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={reconcile}
                  >
                    {t('modules.conflict.reconcile')}
                  </button>
                </div>
              </>
            )}
          </div>
        )}
      </div>
      {view && (
        <ModulesPanel
          key={editorEpoch}
          view={view}
          modules={rows}
          dirtyIds={dirtyIds}
          errors={errors}
          disabled={!!draft?.pending || !!conflict || !!query.error}
          allowOpenEditorSubmit={!!conflict && !query.error && !draft?.pending}
          current={node}
          provider={provider}
          onChange={change}
        />
      )}
      <SaveBar
        dirty={!!draft}
        pending={!!draft?.pending}
        canSave={
          !!draft && !draft.pending && !conflict && !!view && !query.error
        }
        onSave={() => void save()}
        onDiscard={discard}
      />
    </>
  )
}

/**
 * Asks before the user leaves the page with unsaved module drafts. The
 * router holds the navigation until the answer: staying keeps the drafts in
 * the layout's ModuleDraftsProvider, saving lets it through only once every
 * listed draft is saved.
 */
function LeaveReminder({
  names,
  saving,
  onStay,
  onSave,
}: {
  names: string[]
  saving: boolean
  onStay: () => void
  onSave: () => void
}) {
  const { t, i18n } = useTranslation()
  const sheetRef = useRef<HTMLDialogElement>(null)
  const stayRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const dialog = sheetRef.current!
    dialog.showModal()
    // Staying is the default answer, for Enter as for Escape.
    stayRef.current?.focus()
    return () => dialog.close()
  }, [])
  const quoted = names.map((name) => t('modules.leave.quoted', { name }))
  const list = new Intl.ListFormat(localeOf(i18n.resolvedLanguage || 'en'), {
    type: 'conjunction',
  }).format(quoted)
  return (
    <dialog
      ref={sheetRef}
      className="sheet rt-leave"
      aria-labelledby="rt-leave-title"
      aria-describedby="rt-leave-text"
      aria-busy={saving || undefined}
      onCancel={(event) => {
        event.preventDefault()
        if (!saving) onStay()
      }}
      onClick={(event) => {
        if (saving || event.target !== event.currentTarget) return
        const rect = event.currentTarget.getBoundingClientRect()
        if (
          event.clientX < rect.left ||
          event.clientX > rect.right ||
          event.clientY < rect.top ||
          event.clientY > rect.bottom
        )
          onStay()
      }}
    >
      <div className="sheet-head">
        <span className="rt-leave-icon" aria-hidden="true">
          <ModuleIcon name="info" />
        </span>
        <div>
          <h2 id="rt-leave-title">{t('modules.leave.title')}</h2>
          <p id="rt-leave-text">
            {names.length > 1
              ? t('modules.leave.several', { names: list })
              : t('modules.leave.one', { names: list })}
          </p>
        </div>
      </div>
      <div className="sheet-foot">
        <button
          ref={stayRef}
          className="btn btn-ghost"
          type="button"
          disabled={saving}
          onClick={onStay}
        >
          {t('modules.leave.stay')}
        </button>
        <button
          className="btn btn-primary"
          type="button"
          disabled={saving}
          onClick={onSave}
        >
          <span className="rt-leave-label">
            <span aria-hidden={saving || undefined}>
              {t('modules.leave.save')}
            </span>
            <span aria-hidden={!saving || undefined}>
              {t('modules.page.saving')}
            </span>
          </span>
        </button>
      </div>
    </dialog>
  )
}

export default function ModulesPage() {
  const { t } = useTranslation()
  const { profiles, isLoading, error, mutateProfiles } = useProfiles()
  const { uid, select, drafts, update } = useModuleDrafts()
  const items = (profiles?.items ?? []).filter(
    (p): p is Profile =>
      !!p?.uid && (p.type === 'remote' || p.type === 'local'),
  )
  const selected =
    items.find((p) => p.uid === uid) ??
    items.find((p) => p.uid === profiles?.current) ??
    items[0]
  const selectedUid = selected?.uid
  useEffect(() => {
    if (selectedUid && selectedUid !== uid) select(selectedUid)
  }, [selectedUid, uid, select])
  // A draft being saved is not held back: its save goes on after the page closes.
  const unsaved = items.filter((p) => {
    const draft = drafts.get(p.uid)
    return !!draft && !draft.pending
  })
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      unsaved.length > 0 && currentLocation.pathname !== nextLocation.pathname,
  )
  // The cards come in when their data does, each its own glass layer drawn on
  // its own frame: on the way into the page they fade in rather than pop up.
  // A save later rebuilds the grid without that.
  const [entering, setEntering] = useState(true)
  useEffect(() => {
    const timer = window.setTimeout(() => setEntering(false), 1500)
    return () => window.clearTimeout(timer)
  }, [])
  // The subscriptions being saved from the question; their drafts are pending meanwhile.
  const [leaving, setLeaving] = useState<string[] | null>(null)
  const held = leaving ? items.filter((p) => leaving.includes(p.uid)) : unsaved
  // A draft saved or discarded while the question is open leaves nothing to
  // ask about; this is also how a save from the question lets the navigation through.
  const blockedWithoutDrafts =
    blocker.state === 'blocked' && !unsaved.length && !leaving
  useEffect(() => {
    if (blockedWithoutDrafts && blocker.state === 'blocked') blocker.proceed()
  }, [blockedWithoutDrafts, blocker])
  function stay() {
    if (blocker.state === 'blocked') blocker.reset()
    // Back on the page, show a subscription whose draft the reminder was about.
    if (unsaved.length && !unsaved.some((p) => p.uid === selectedUid))
      select(unsaved[0].uid)
  }
  async function saveAndLeave() {
    if (blocker.state !== 'blocked' || leaving) return
    const uids = unsaved.map((p) => p.uid)
    setLeaving(uids)
    const failed: string[] = []
    for (const key of uids) {
      const draft = drafts.get(key)
      if (draft && !(await saveDraft(key, draft, update, t))) failed.push(key)
    }
    if (failed.length) {
      blocker.reset()
      // Back on the page, show a subscription whose save failed, with its error.
      if (!failed.some((key) => key === selectedUid)) select(failed[0])
    }
    setLeaving(null)
  }
  return (
    <section
      id="page-routing"
      data-page="routing"
      data-entering={entering || undefined}
      className="orbita-modules page-routing"
      aria-label={t('modules.page.title')}
    >
      {selected ? (
        <ProfileModules
          key={selected.uid}
          profiles={items}
          selected={selected}
          current={profiles?.current}
        />
      ) : (
        <>
          <PageHeader />
          {error ? (
            <Notice
              action={
                <button type="button" onClick={() => void mutateProfiles()}>
                  {t('shared.actions.retry')}
                </button>
              }
            >
              {t('modules.notices.profilesFailed', {
                detail: errorDetail(error),
              })}
            </Notice>
          ) : !profiles && isLoading ? (
            <Notice info>{t('modules.notices.profilesLoading')}</Notice>
          ) : (
            <div className="rt-empty glass">
              <ModuleIcon name="modules" />
              <strong>{t('modules.empty.title')}</strong>
              <p>{t('modules.empty.text')}</p>
              <Link className="btn btn-primary" to="/profile">
                <ModuleIcon name="layers" />
                {t('modules.empty.action')}
              </Link>
            </div>
          )}
        </>
      )}
      {blocker.state === 'blocked' && held.length > 0 && (
        <LeaveReminder
          names={held.map((p) => p.name || p.uid)}
          saving={!!leaving}
          onStay={stay}
          onSave={() => void saveAndLeave()}
        />
      )}
    </section>
  )
}
