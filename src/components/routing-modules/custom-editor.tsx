import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'

import { OrbitaSelect } from '@/components/orbita/orbita-select'
import type {
  CustomModule,
  RouteAction,
  RoutingModulesView,
} from '@/services/routing-modules'
import getSystem from '@/utils/get-system'

import { ModuleIcon } from './module-icon'
import { ActionSelect } from './route-picker'

// The core sees an executable's name: with its extension on Windows, without one on macOS.
const PROCESS_EXAMPLE = getSystem() === 'macos' ? 'Telegram' : 'game.exe'

interface CustomEditorProps {
  original: CustomModule | null
  disabled?: boolean
  action: RouteAction
  view: RoutingModulesView
  onSubmit: (custom: CustomModule, action: RouteAction) => void
  onDelete?: () => void
  onClose: () => void
}

const conditionTypes = ['domainSuffixes', 'domains', 'processes'] as const
type ConditionType = (typeof conditionTypes)[number]
/** The core's own rule names, in every language. */
const RULE_NAMES: Record<ConditionType, string> = {
  domainSuffixes: 'DOMAIN-SUFFIX',
  domains: 'DOMAIN',
  processes: 'PROCESS-NAME',
}
interface Condition {
  id: number
  type: ConditionType
  value: string
}

function initialConditions(original: CustomModule | null): Condition[] {
  const result: Condition[] = []
  if (original) {
    for (const type of conditionTypes) {
      for (const value of original[type]) {
        result.push({ id: result.length, type, value })
      }
    }
  }
  return result.length ? result : [{ id: 0, type: 'domainSuffixes', value: '' }]
}

function conditionValue(condition: Condition) {
  const value = condition.value.trim()
  return condition.type === 'domainSuffixes'
    ? value.replace(/^\*?\./, '')
    : value
}

export function CustomEditor({
  original,
  disabled,
  action,
  view,
  onSubmit,
  onDelete,
  onClose,
}: CustomEditorProps) {
  const { t } = useTranslation()
  const sheetRef = useRef<HTMLDialogElement>(null)
  const id = useId()
  const conditionOptions = conditionTypes.map((value) => ({
    value,
    label: RULE_NAMES[value],
  }))
  const [name, setName] = useState(original?.name ?? '')
  const [enabled, setEnabled] = useState(original?.enabled ?? true)
  const [destination, setDestination] = useState(action)
  const [conditions, setConditions] = useState(() =>
    initialConditions(original),
  )
  const nextIdRef = useRef(conditions.length)
  const [attempted, setAttempted] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  useEffect(() => {
    const dialog = sheetRef.current!
    dialog.showModal()
    dialog.querySelector<HTMLInputElement>('input[name="name"]')?.focus()
    return () => dialog.close()
  }, [])

  function updateCondition(
    id: number,
    changes: Partial<Pick<Condition, 'type' | 'value'>>,
  ) {
    setConditions((current) =>
      current.map((item) => (item.id === id ? { ...item, ...changes } : item)),
    )
  }
  const values = conditions.map(conditionValue)
  const nameMissing = !name.trim()
  const conditionsMissing = values.every((value) => value === '')
  function submit(event: FormEvent) {
    event.preventDefault()
    if (disabled) return
    setAttempted(true)
    if (nameMissing || conditionsMissing) {
      const bad = nameMissing ? 'input[name="name"]' : 'input[data-condition]'
      sheetRef.current?.querySelector<HTMLInputElement>(bad)?.focus()
      return
    }
    const custom: CustomModule = {
      name: name.trim(),
      enabled,
      domains: [],
      domainSuffixes: [],
      processes: [],
    }
    conditions.forEach((condition, index) => {
      const value = values[index]
      if (value) custom[condition.type].push(value)
    })
    onSubmit(custom, destination)
  }
  const title = original
    ? t('modules.editor.titleEdit', { name: original.name })
    : t('modules.editor.titleNew')
  return (
    <dialog
      ref={sheetRef}
      className="sheet"
      aria-labelledby={id + '-title'}
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          const rect = event.currentTarget.getBoundingClientRect()
          if (
            event.clientX < rect.left ||
            event.clientX > rect.right ||
            event.clientY < rect.top ||
            event.clientY > rect.bottom
          )
            onClose()
        }
      }}
    >
      <div className="sheet-head">
        <div>
          <h2 id={id + '-title'}>{title}</h2>
          <p>{t('modules.editor.description')}</p>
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
      <form id={id + '-form'} className="sheet-body" onSubmit={submit}>
        <label className="f-row">
          <span>{t('modules.editor.name')}</span>
          <input
            className={
              'f-input' + (attempted && nameMissing ? ' is-invalid' : '')
            }
            name="name"
            placeholder={t('modules.editor.namePlaceholder')}
            autoComplete="off"
            aria-invalid={attempted && nameMissing}
            value={name}
            onChange={(event) => setName(event.currentTarget.value)}
          />
        </label>
        <div className="f-row">
          <span>{t('modules.editor.conditions')}</span>
          <div className="conds">
            {conditions.map((condition) => (
              <div className="cond-row" key={condition.id}>
                <OrbitaSelect
                  label={t('modules.editor.conditionType')}
                  value={condition.type}
                  options={conditionOptions}
                  onChange={(type) => updateCondition(condition.id, { type })}
                />
                <input
                  className={
                    'f-input' +
                    (attempted && conditionsMissing ? ' is-invalid' : '')
                  }
                  data-condition={condition.id}
                  aria-label={t('modules.editor.condition')}
                  placeholder={
                    condition.type === 'processes'
                      ? PROCESS_EXAMPLE
                      : 'example.com'
                  }
                  autoComplete="off"
                  spellCheck={false}
                  aria-invalid={attempted && conditionsMissing}
                  value={condition.value}
                  onChange={(event) =>
                    updateCondition(condition.id, {
                      value: event.currentTarget.value,
                    })
                  }
                />
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={t('modules.editor.removeCondition')}
                  onClick={() => {
                    if (conditions.length === 1)
                      updateCondition(condition.id, { value: '' })
                    else
                      setConditions(
                        conditions.filter((item) => item.id !== condition.id),
                      )
                  }}
                >
                  <ModuleIcon name="close" />
                </button>
              </div>
            ))}
          </div>
          <button
            className="btn btn-ghost btn-sm cond-add"
            type="button"
            onClick={() => {
              const id = nextIdRef.current++
              setConditions([
                ...conditions,
                { id, type: 'domainSuffixes', value: '' },
              ])
              requestAnimationFrame(() =>
                sheetRef.current
                  ?.querySelector<HTMLInputElement>(
                    'input[data-condition="' + id + '"]',
                  )
                  ?.focus(),
              )
            }}
          >
            <ModuleIcon name="plus" />
            {t('modules.editor.addCondition')}
          </button>
          <small>{t('modules.editor.conditionsHint')}</small>
        </div>
        <div className="f-row">
          <span>{t('modules.editor.destination')}</span>
          <ActionSelect
            action={destination}
            view={view}
            onChoose={setDestination}
          />
        </div>
        <label className="f-switch">
          <div>
            <strong>{t('modules.editor.enabled')}</strong>
            <small>{t('modules.editor.enabledHint')}</small>
          </div>
          <span className="switch">
            <input
              type="checkbox"
              aria-label={t('modules.editor.enabled')}
              checked={enabled}
              onChange={(event) => setEnabled(event.currentTarget.checked)}
            />
            <span />
          </span>
        </label>
        {disabled && (
          <p role="status" className="f-note is-info">
            {t('modules.editor.wait')}
          </p>
        )}
        {attempted && (nameMissing || conditionsMissing) && (
          <p role="alert" className="f-note">
            <ModuleIcon name="alert" />
            {nameMissing
              ? t('modules.editor.nameMissing')
              : t('modules.editor.conditionsMissing')}
          </p>
        )}
      </form>
      <div className="sheet-foot">
        {onDelete && (
          <button
            type="button"
            className="btn btn-danger"
            disabled={disabled}
            onClick={() => {
              if (confirmDelete) onDelete()
              else setConfirmDelete(true)
            }}
          >
            <ModuleIcon name="trash" />
            {confirmDelete
              ? t('modules.editor.confirmDelete')
              : t('shared.actions.delete')}
          </button>
        )}
        <button className="btn btn-ghost" type="button" onClick={onClose}>
          {t('shared.actions.cancel')}
        </button>
        <button
          className="btn btn-primary"
          type="submit"
          form={id + '-form'}
          disabled={disabled}
        >
          {original ? t('modules.editor.done') : t('modules.editor.add')}
        </button>
      </div>
    </dialog>
  )
}
