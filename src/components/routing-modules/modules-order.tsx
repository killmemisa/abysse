import {
  DragDropProvider,
  KeyboardSensor,
  PointerSensor,
  type DragEndEvent,
} from '@dnd-kit/react'
import { isSortable, useSortable } from '@dnd-kit/react/sortable'
import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { OrbitaIcon } from '@/components/profile/orbita-icon'
import type { ModulePlacement, RoutingModule } from '@/services/bindings'

import {
  dropModule,
  foldSummary,
  orderEntries,
  placementsOf,
  REVEAL_STEP,
  ruleParts,
  type OrderEntry,
  type RuleOrder,
} from './module-order'

export type CardFace = {
  badge: ReactNode
  name: string
  route: string
  /** «direct» and «block» routes are coloured like the rules' DIRECT and REJECT. */
  routeKind?: string
}

/** The class that colours a rule's policy: going direct, or turned away. */
function policyTone(policy: string) {
  const name = policy.toUpperCase()
  if (name === 'DIRECT') return ' is-direct'
  if (name === 'REJECT' || name === 'REJECT-DROP' || name === 'BLOCK')
    return ' is-block'
  return ''
}

type Props = {
  order: RuleOrder
  modules: RoutingModule[]
  disabled: boolean
  face: (row: RoutingModule) => CardFace
  onChange: (modules: RoutingModule[], editId: string) => void
}

const entryId = (entry: OrderEntry) =>
  entry.kind === 'rule'
    ? `rule-${entry.index}`
    : entry.kind === 'fold'
      ? `fold-${entry.key}`
      : entry.kind === 'auto'
        ? 'auto'
        : entry.placement.id

/** A line the cards move around: a rule, a fold or the usual place. */
function Fixed({
  entry,
  index,
  className,
  children,
}: {
  entry: OrderEntry
  index: number
  className: string
  children: ReactNode
}) {
  const { ref, handleRef } = useSortable({
    id: entryId(entry),
    index,
    disabled: { draggable: true, droppable: false },
  })
  // The library marks a draggable's handle as a disabled button when it cannot
  // move: an empty handle takes that, not the rule or the fold's button.
  return (
    <li ref={ref} className={className}>
      <span ref={handleRef} hidden />
      {children}
    </li>
  )
}

function Card({
  placement,
  index,
  row,
  face,
  disabled,
  onUnpin,
}: {
  placement: ModulePlacement
  index: number
  row: RoutingModule
  face: CardFace
  disabled: boolean
  onUnpin: () => void
}) {
  const { t } = useTranslation()
  const { ref, handleRef, isDragging } = useSortable({
    id: placement.id,
    index,
    disabled,
  })
  const pinned = placement.pinned || !!row.pin
  return (
    <li
      ref={ref}
      className={`rt-flow-card glass${isDragging ? ' is-dragging' : ''}${placement.lost ? ' is-lost' : ''}`}
      data-service={placement.id}
    >
      <button
        type="button"
        ref={handleRef}
        className="rt-grip"
        disabled={disabled}
        title={t('modules.panel.drag', { name: face.name })}
        aria-label={t('modules.panel.drag', { name: face.name })}
      >
        <OrbitaIcon name="grip" />
      </button>
      {face.badge}
      <span className="svc-copy">
        <strong>{face.name}</strong>
        <small>
          {placement.lost ? (
            t('modules.order.lost')
          ) : (
            <>
              <span
                className={
                  face.routeKind === 'direct'
                    ? 'rt-flow-route is-direct'
                    : face.routeKind === 'block'
                      ? 'rt-flow-route is-block'
                      : 'rt-flow-route'
                }
              >
                {face.route}
              </span>
              {pinned && ` · ${t('modules.order.pinned')}`}
            </>
          )}
        </small>
      </span>
      {pinned && (
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          disabled={disabled}
          onClick={onUnpin}
        >
          {t('modules.order.unpin')}
        </button>
      )}
    </li>
  )
}

/**
 * The «Порядок» tab: the subscription's rules top to bottom as the core checks
 * them, with the cards of the modules that change a route among them. A card
 * dragged between two rules is pinned there.
 */
export function ModulesOrder({
  order,
  modules,
  disabled,
  face,
  onChange,
}: Props) {
  const { t } = useTranslation()
  const [revealed, setRevealed] = useState<ReadonlyMap<number, number>>(
    () => new Map(),
  )
  const placed = { ...order, placements: placementsOf(order, modules) }
  const entries = orderEntries(placed, modules, revealed)
  const rows = new Map(modules.map((row) => [row.id, row]))

  function drop(event: DragEndEvent) {
    const { operation, canceled } = event
    const { source, target } = operation
    if (canceled || !target || !isSortable(source)) return
    const { index: to, initialIndex: from } = source.sortable
    const moved = entries[from]
    if (from === to || moved?.kind !== 'module') return
    const next = dropModule(placed, entries, modules, from, to)
    if (next) onChange(next, moved.placement.id)
  }

  function unpin(id: string) {
    onChange(
      modules.map((row) => (row.id === id ? { ...row, pin: null } : row)),
      id,
    )
  }

  return (
    <div className="rt-flow">
      <p className="rt-flow-hint">
        <OrbitaIcon name="sort" />
        <span>
          {placed.placements.length
            ? t('modules.order.hint')
            : t('modules.order.empty')}
        </span>
      </p>
      <DragDropProvider
        sensors={[PointerSensor, KeyboardSensor]}
        onDragEnd={drop}
      >
        <ol className="rt-flow-list" aria-label={t('modules.order.list')}>
          {entries.map((entry, index) => {
            const key = entryId(entry)
            if (entry.kind === 'module') {
              const row = rows.get(entry.placement.id)
              if (!row) return null
              return (
                <Card
                  key={key}
                  placement={entry.placement}
                  index={index}
                  row={row}
                  face={face(row)}
                  disabled={disabled}
                  onUnpin={() => unpin(row.id)}
                />
              )
            }
            if (entry.kind === 'auto')
              return (
                <Fixed
                  key={key}
                  entry={entry}
                  index={index}
                  className="rt-flow-auto"
                >
                  <span>{t('modules.order.auto')}</span>
                </Fixed>
              )
            if (entry.kind === 'fold') {
              const count = entry.to - entry.from
              const kinds = foldSummary(order.rules, entry.from, entry.to)
              return (
                <Fixed
                  key={key}
                  entry={entry}
                  index={index}
                  className="rt-flow-fold"
                >
                  <button
                    type="button"
                    onClick={() =>
                      setRevealed((current) =>
                        new Map(current).set(
                          entry.key,
                          (current.get(entry.key) ?? 0) + REVEAL_STEP,
                        ),
                      )
                    }
                  >
                    <OrbitaIcon name="more" />
                    <strong>{t('modules.order.fold', { count })}</strong>
                    <small>
                      {kinds
                        .map(({ type, count: n }) => `${type} ×${n}`)
                        .join(' · ')}
                    </small>
                  </button>
                </Fixed>
              )
            }
            const parts = ruleParts(order.rules[entry.index])
            return (
              <Fixed
                key={key}
                entry={entry}
                index={index}
                className="rt-flow-rule"
              >
                <span className="rt-flow-n">{entry.index + 1}</span>
                <span className="rt-flow-type">{parts.type}</span>
                <span
                  className="rt-flow-value"
                  title={order.rules[entry.index]}
                >
                  {parts.value}
                  {parts.options.length > 0 && (
                    <em> · {parts.options.join(', ')}</em>
                  )}
                </span>
                <span className={`rt-flow-policy${policyTone(parts.policy)}`}>
                  {parts.policy}
                </span>
              </Fixed>
            )
          })}
        </ol>
      </DragDropProvider>
    </div>
  )
}
