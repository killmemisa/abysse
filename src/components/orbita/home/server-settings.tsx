import '@/components/profile/profile-dialog.css'
import './server-tools.css'

import {
  Button,
  IconButton,
  InputBase,
  MenuItem,
  Select,
  ToggleButton,
  ToggleButtonGroup,
} from '@mui/material'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { dump, load, JSON_SCHEMA } from 'js-yaml'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { BaseDialog, MonacoEditor, Switch } from '@/components/base'
import { fingerprintName } from '@/components/profile/fingerprint-names'
import { OrbitaIcon } from '@/components/profile/orbita-icon'
import { QrViewer } from '@/components/profile/qr-viewer'
import { useVerge } from '@/hooks/use-verge'
import type { JsonValue } from '@/services/bindings'
import {
  getServerSettings,
  setServerEdit,
  type ServerSettings,
} from '@/services/cmds'
import { mutate } from '@/services/mutate'
import { showNotice } from '@/services/notice-service'
import { useThemeMode } from '@/services/states'

import { declaredCountry, nodeLabel } from '../countries'
import { Flag } from '../flag'

import { AFTER_SERVER_EDIT, serverEditId } from './server-edit'
import {
  COMPATIBLE_FINGERPRINT,
  FINGERPRINT,
  LABEL_LIMIT,
  MLKEM,
  NETWORKS,
  REALITY_FINGERPRINTS,
  XHTTP_MODES,
  applyFields,
  fieldsToSave,
  fromYaml,
  firstAt,
  hasNetwork,
  kindOf,
  labelLength,
  listText,
  networkOf,
  parseList,
  problems,
  realityKeyMissing,
  refusedField,
  same,
  shownChecks,
  secretKeys,
  securityChoices,
  securityOf,
  sniKey,
  takesFingerprint,
  text,
  typedText,
  isVision,
  valueAt,
  visionAllowed,
  withFirst,
  withExact,
  withNetwork,
  withNetworkOf,
  withSecurity,
  withSecurityOf,
  withSwitch,
  withValue,
  withXhttpExtra,
  withoutEmptyItems,
  xhttpExtraOf,
  yamlServer,
  type Security,
  type Server,
} from './server-settings-model'
import { shareLink, type ShareProblem } from './server-share'

const failureOf = (error: unknown) =>
  typeof error === 'object' && error !== null
    ? (error as { code?: string; detail?: string })
    : { detail: String(error) }

type Loaded =
  | { state: 'loading' }
  | { state: 'failed'; message: string }
  | { state: 'ready'; settings: ServerSettings }

type Field =
  | 'label'
  | 'server'
  | 'port'
  | 'network'
  | 'sni'
  | 'alpn'
  | 'fingerprint'
  | 'publicKey'
  | 'yaml'

const EXTRA = 'xhttp-opts.extra'
/** What a QR code of level M holds, in bytes; links are ASCII. */
const QR_LIMIT = 2300

/** The two chevrons of a list's value, as iOS draws them. */
function UpDown({ className }: { className?: string }) {
  return (
    <svg
      className={`${className ?? ''} cfg-updown`}
      viewBox="0 0 12 18"
      aria-hidden="true"
    >
      <path d="M3 7l3-3 3 3M3 11l3 3 3-3" />
    </svg>
  )
}

interface Props {
  open: boolean
  profileUid: string
  /** The subscription's name of the server. */
  name: string
  /** The person's label of it, when there is one. */
  label?: string
  onClose: () => void
}

export function ServerSettingsDialog({
  open,
  profileUid,
  name,
  label: givenLabel,
  onClose,
}: Props) {
  const { t, i18n } = useTranslation()
  const plainName = nodeLabel(name, i18n.resolvedLanguage || 'en')
  const themeMode = useThemeMode()
  const { verge } = useVerge()
  const [loaded, setLoaded] = useState<Loaded>({ state: 'loading' })
  const [wanted, setWanted] = useState<Server>({})
  const [label, setLabel] = useState('')
  const [portText, setPortText] = useState('')
  const [tab, setTab] = useState<'form' | 'yaml'>('form')
  const [yaml, setYaml] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [refused, setRefused] = useState<Partial<Record<Field, string>>>({})
  const [tried, setTried] = useState(false)
  // Lists typed as words separated by commas keep their text while it is typed.
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [revealed, setRevealed] = useState<Record<string, boolean>>({})
  // A fingerprint the person picked is kept in the edit even when it equals the
  // subscription's: it then holds against a fingerprint chosen for the whole subscription.
  const [fpExplicit, setFpExplicit] = useState(false)
  const [qrOpen, setQrOpen] = useState(false)
  // The flow encryption «none» took away, brought back on leaving none unless Flow was chosen since.
  const [flowBack, setFlowBack] = useState<JsonValue | undefined>(undefined)
  const lockRef = useRef(false)
  // Each opening is a session: a save that ends after it never closes the next one.
  const sessionRef = useRef(0)
  useEffect(() => {
    if (open) sessionRef.current += 1
  }, [open])
  useEffect(
    () => () => {
      sessionRef.current += 1
    },
    [],
  )

  // Every opening reads the server afresh.
  const [wasOpen, setWasOpen] = useState(false)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) setLoaded({ state: 'loading' })
  }
  useEffect(() => {
    if (!open) return
    let current = true
    getServerSettings(profileUid, name).then(
      (settings) => {
        if (!current) return
        // The form starts from the subscription and the person's edit, not from what the core
        // runs: Abysse's own fixes would otherwise be saved as the person's edit.
        const start = applyFields(settings.base, settings.edit?.fields)
        setWanted(start)
        setLabel(settings.edit?.label ?? '')
        setPortText(text(start.port))
        setYaml('')
        setTab('form')
        setError('')
        setRefused({})
        setTried(false)
        setDrafts({})
        setRevealed({})
        setFlowBack(undefined)
        setFpExplicit(FINGERPRINT in (settings.edit?.fields ?? {}))
        setLoaded({ state: 'ready', settings })
      },
      (failure) => {
        if (!current) return
        const { code, detail } = failureOf(failure)
        setLoaded({
          state: 'failed',
          message:
            code === 'SERVER_NOT_RUNNING'
              ? t('home.abysse.serverSettings.errors.notRunning')
              : code === 'SERVER_NOT_EDITABLE'
                ? t('home.abysse.serverSettings.errors.notEditable')
                : t('home.abysse.serverSettings.errors.loadFailed', {
                    message: detail ?? '',
                  }),
        })
      },
    )
    return () => {
      current = false
    }
  }, [open, profileUid, name, t])

  const settings = loaded.state === 'ready' ? loaded.settings : null
  const base = settings?.base ?? {}
  const hasEdit = !!(
    settings?.edit &&
    (settings.edit.label || Object.keys(settings.edit.fields ?? {}).length)
  )
  const found = problems(base, wanted, label, portText)
  // What a choice from a list breaks shows at once; what is typed, once a save was tried.
  const shownAtOnce = ['label', 'publicKey', 'fingerprint']
  const shownProblem = (field: keyof typeof found) =>
    tried || shownAtOnce.includes(field)
      ? found[field] && t(`home.abysse.serverSettings.errors.${found[field]}`)
      : undefined

  // The extra xhttp options are typed as YAML: a text that does not read keeps the last good one.
  const readExtra = (value: string): { extra?: Server; problem?: string } => {
    if (!value.trim()) return { extra: {} }
    let parsed: unknown
    try {
      parsed = load(value, { schema: JSON_SCHEMA })
    } catch (failure) {
      return {
        problem: t('home.abysse.serverSettings.errors.yamlParse', {
          message: failure instanceof Error ? failure.message.split('\n')[0] : '',
        }),
      }
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
      return { problem: t('home.abysse.serverSettings.errors.extraMap') }
    if (['path', 'host', 'mode'].some((key) => key in parsed))
      return { problem: t('home.abysse.serverSettings.errors.extraOwn') }
    return { extra: parsed as Server }
  }
  const extraDraft = drafts[EXTRA]
  const extraProblem =
    extraDraft === undefined ? undefined : readExtra(extraDraft).problem

  // The YAML tab and the form share one server: switching reads the text back first.
  const readYaml = (): Server | null => {
    let parsed: unknown
    try {
      parsed = load(yaml, { schema: JSON_SCHEMA })
    } catch (failure) {
      setRefused({
        yaml: t('home.abysse.serverSettings.errors.yamlParse', {
          message: failure instanceof Error ? failure.message.split('\n')[0] : '',
        }),
      })
      return null
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      setRefused({ yaml: t('home.abysse.serverSettings.errors.yamlMap') })
      return null
    }
    const server = parsed as Server
    if (server.name !== base.name) {
      setRefused({ yaml: t('home.abysse.serverSettings.errors.yamlName') })
      return null
    }
    return server
  }
  const switchTab = (next: 'form' | 'yaml') => {
    if (next === tab) return
    if (next === 'yaml') {
      if (extraProblem) return
      setYaml(
        dump(yamlServer(wanted, fpExplicit), { lineWidth: -1, noRefs: true }),
      )
      setRefused({})
      setTab('yaml')
      return
    }
    const server = readYaml()
    if (!server) return
    const back = fromYaml(server, base)
    setWanted(back.wanted)
    setPortText(text(back.wanted.port))
    setDrafts({})
    setFlowBack(undefined)
    setFpExplicit(back.explicitFingerprint)
    setTab('form')
  }

  const save = async (edit: 'form' | 'revert') => {
    if (lockRef.current || !settings) return
    let next = wanted
    let explicit = fpExplicit
    if (edit === 'form') {
      if (tab === 'yaml') {
        const server = readYaml()
        if (!server) return
        const back = fromYaml(server, base)
        next = back.wanted
        explicit = back.explicitFingerprint
      } else {
        setTried(true)
        if (Object.keys(found).length || (network === 'xhttp' && extraProblem))
          return
      }
    }
    const fields =
      edit === 'form' ? fieldsToSave(base, withoutEmptyItems(next), explicit) : {}
    // The core drops Reality without its key and runs plain TLS; the backend refuses it too.
    if (realityKeyMissing(fields)) {
      setRefused({
        [tab === 'yaml' ? 'yaml' : 'publicKey']: t(
          'home.abysse.serverSettings.errors.publicKeyRequired',
        ),
      })
      return
    }
    const shown = edit === 'form' ? label.trim() : ''
    const payload =
      shown || Object.keys(fields).length
        ? { ...(shown ? { label: shown } : {}), fields }
        : null
    lockRef.current = true
    const session = sessionRef.current
    setSaving(true)
    setError('')
    setRefused({})
    try {
      const result = await mutate(
        () => setServerEdit(profileUid, name, payload),
        {
          id: serverEditId(profileUid),
          errorNotice: false,
          revalidate: AFTER_SERVER_EDIT,
        },
      )
      if (session !== sessionRef.current) return
      const outcome = result.value
      if (!result.ok) setError(t('home.abysse.serverSettings.errors.busy'))
      else if (outcome.status === 'invalid')
        setError(
          t('home.abysse.serverSettings.errors.coreRejected', {
            message: outcome.message,
          }),
        )
      else if (outcome.status !== 'valid')
        setError(t('home.abysse.serverSettings.errors.skipped'))
      else {
        if (edit === 'revert')
          showNotice.success(t('home.abysse.serverSettings.reverted'))
        onClose()
      }
    } catch (failure) {
      if (session !== sessionRef.current) return
      const { code, detail = '' } = failureOf(failure)
      if (code === 'SERVER_EDIT_INVALID') {
        const field = refusedField(detail)
        const message =
          field === 'port'
            ? t('home.abysse.serverSettings.errors.portRange')
            : field === 'server'
              ? t('home.abysse.serverSettings.errors.serverSpaces')
              : field === 'sni'
                ? t('home.abysse.serverSettings.errors.sniSpaces')
                : field === 'network'
                  ? t('home.abysse.serverSettings.errors.networkUnknown')
                  : field === 'publicKey'
                    ? t('home.abysse.serverSettings.errors.publicKeyRequired')
                    : field === 'fingerprint'
                    ? t('home.abysse.serverSettings.errors.fingerprintReality')
                    : field === 'label'
                      ? t('home.abysse.serverSettings.errors.labelLong')
                      : field === 'yaml'
                        ? t('home.abysse.serverSettings.errors.yamlName')
                        : null
        // In the YAML tab every refusal belongs to the text; a refusal for a row the form hides
        // would show nowhere, so it is the window's.
        const hidden =
          field !== null &&
          field !== 'yaml' &&
          field !== 'alpn' &&
          !shownChecks(next).has(field)
        const place = tab === 'yaml' ? 'yaml' : hidden ? null : field
        if (message && place) setRefused({ [place]: message })
        else if (message) setError(message)
        else
          setError(
            t('home.abysse.serverSettings.errors.failed', { message: detail }),
          )
      } else
        setError(
          code === 'SERVER_NOT_RUNNING'
            ? t('home.abysse.serverSettings.errors.notRunning')
            : code === 'SERVER_NOT_EDITABLE'
              ? t('home.abysse.serverSettings.errors.notEditable')
              : t('home.abysse.serverSettings.errors.failed', {
                  message: detail,
                }),
        )
    } finally {
      lockRef.current = false
      setSaving(false)
    }
  }

  const shownValue = (value: JsonValue | undefined) =>
    value === undefined || value === null || value === ''
      ? t('home.abysse.serverSettings.notes.notSet')
      : typeof value === 'boolean'
        ? t(
            value
              ? 'home.abysse.serverSettings.notes.on'
              : 'home.abysse.serverSettings.notes.off',
          )
        : Array.isArray(value)
          ? value.join(', ')
          : typeof value === 'object'
            ? '…'
            : String(value)

  /** Under a changed row: the subscription's value and a way back to it. */
  const backTo = (shown: string, onRevert: () => void) => (
    <span className="cfg-was">
      {t('home.abysse.serverSettings.notes.inSubscription', { value: shown })}
      <span aria-hidden="true"> · </span>
      <button
        type="button"
        className="cfg-revert"
        disabled={saving}
        onClick={onRevert}
      >
        {t('home.abysse.serverSettings.notes.revert')}
      </button>
    </span>
  )
  const changedAt = (path: readonly string[], shown?: string) => {
    const was = valueAt(base, path)
    if (same(was, valueAt(wanted, path))) return null
    return backTo(shown ?? shownValue(was), () => {
      setWanted(withExact(wanted, path, was))
      setDrafts(({ [path.join('.')]: _, ...rest }) => rest)
      if (path[0] === 'port') setPortText(text(was))
    })
  }

  /**
   * One line of a group: the name on the left, the value on the right, and under it what the
   * line needs said — a problem, a warning, the subscription's value.
   */
  const row = ({
    id,
    title,
    control,
    problem,
    warning,
    note,
    back,
    block,
    labelled = true,
    aside,
  }: {
    id: string
    title: string
    control: (describedBy: string | undefined) => ReactNode
    problem?: string | false | null
    warning?: ReactNode
    note?: ReactNode
    /** The subscription's value and the way back to it; its presence marks the row changed. */
    back?: ReactNode
    /** The value stands under the name, across the group: for text of several lines. */
    block?: boolean
    /** The control is a native one the name can label; a list labels itself by the name's id. */
    labelled?: boolean
    /** The control stands beside the name and what is said under it, in the row's middle. */
    aside?: boolean
  }) => {
    const subId = `${id}-sub`
    const hasSub = !!(problem || warning || note || back)
    const name = (
      <label
        className="cfg-label"
        id={`${id}-label`}
        htmlFor={labelled ? id : undefined}
      >
        <span>{title}</span>
        {back && <span className="cfg-dot" aria-hidden="true" />}
      </label>
    )
    const sub = hasSub && (
      <div className="cfg-sub" id={subId}>
        {problem && <span className="cfg-error">{problem}</span>}
        {warning && <span className="cfg-warn">{warning}</span>}
        {note && <span>{note}</span>}
        {back}
      </div>
    )
    const classes = `cfg-item${problem ? ' is-error' : ''}${block ? ' is-block' : ''}${aside ? ' is-aside' : ''}`
    if (aside)
      return (
        <div key={id} className={classes}>
          <div className="cfg-row">
            <div className="cfg-copy">
              {name}
              {sub}
            </div>
            <div className="cfg-value">
              {control(hasSub ? subId : undefined)}
            </div>
          </div>
        </div>
      )
    return (
      <div key={id} className={classes}>
        <div className="cfg-row">
          {name}
          {!block && (
            <div className="cfg-value">
              {control(hasSub ? subId : undefined)}
            </div>
          )}
        </div>
        {block && control(hasSub ? subId : undefined)}
        {sub}
      </div>
    )
  }

  const section = (
    id: string,
    caption: string,
    rows: ReactNode[],
    notes: (string | false | null | undefined)[] = [],
  ) => (
    <section className="cfg-section" key={id} aria-labelledby={`cfg-sec-${id}`}>
      <h3 className="cfg-caption" id={`cfg-sec-${id}`}>
        {caption}
      </h3>
      <div className="cfg-group">{rows}</div>
      {notes.filter(Boolean).map((note) => (
        <p className="cfg-foot" key={note as string}>
          {note}
        </p>
      ))}
    </section>
  )

  const textRow = ({
    field,
    path,
    title,
    problem,
    first,
    list,
    keepEmpty,
    placeholder,
    mono,
    secret,
    note,
  }: {
    field?: Field
    path: readonly string[]
    title: string
    problem?: string | false
    /** The option is a list and the field holds its first item. */
    first?: boolean
    /** The option is a list typed as words separated by commas. */
    list?: boolean
    /** Clearing the field leaves an empty value rather than taking the option away. */
    keepEmpty?: boolean
    placeholder?: string
    mono?: boolean
    /** Hidden behind dots until the eye shows it. */
    secret?: boolean
    note?: ReactNode
  }) => {
    const key = path.join('.')
    const id = `cfg-${path.join('-')}`
    const stored = first
      ? firstAt(wanted, path)
      : list
        ? listText(valueAt(wanted, path))
        : text(valueAt(wanted, path))
    const draft = drafts[key]
    const draftHolds =
      draft !== undefined &&
      (list
        ? same(parseList(draft), parseList(stored))
        : draft.trim() === stored)
    const shown = draftHolds ? draft : stored
    // A subscription's own empty value stays empty rather than going away.
    const keep = keepEmpty || valueAt(base, path) === ''
    const message = problem || (field && refused[field])
    const visible = !secret || !!revealed[key]
    return row({
      id,
      title,
      problem: message,
      note,
      back: changedAt(path, secret ? '••••' : undefined),
      control: (describedBy) => (
        <>
          <input
            id={id}
            className={`cfg-input${mono ? ' is-mono' : ''}`}
            type={visible ? 'text' : 'password'}
            value={shown}
            placeholder={placeholder}
            disabled={saving}
            spellCheck={false}
            autoComplete="off"
            aria-invalid={message ? true : undefined}
            aria-describedby={describedBy}
            onChange={(event) => {
              const value = event.target.value
              setDrafts((now) => ({ ...now, [key]: value }))
              setWanted(
                first
                  ? withFirst(wanted, path, value.trim())
                  : list
                    ? withValue(wanted, path, parseList(value))
                    : withValue(wanted, path, typedText(value, keep), keep),
              )
              if (field) setRefused(({ [field]: _, ...rest }) => rest)
            }}
          />
          {secret && (
            <IconButton
              className="cfg-eye"
              aria-label={t('home.abysse.serverSettings.fields.show', {
                field: title,
              })}
              aria-pressed={visible}
              disabled={saving}
              onClick={() =>
                setRevealed((now) => ({ ...now, [key]: !now[key] }))
              }
            >
              <OrbitaIcon name="eye" />
            </IconButton>
          )}
        </>
      ),
    })
  }

  const switchRow = ({
    path,
    title,
    checked,
    note,
    warning,
    back,
    onChange,
  }: {
    path: readonly string[]
    title: string
    checked: boolean
    note?: ReactNode
    warning?: ReactNode
    /** In place of the subscription's value and its way back. */
    back?: ReactNode
    onChange?: (on: boolean) => void
  }) => {
    const id = `cfg-${path.join('-')}`
    return row({
      id,
      title,
      note,
      warning,
      back: back === undefined ? changedAt(path) : back,
      aside: true,
      control: (describedBy) => (
        <Switch
          checked={checked}
          disabled={saving}
          slotProps={{
            input: { id, 'aria-describedby': describedBy },
          }}
          onChange={(_, on) =>
            onChange
              ? onChange(on)
              : setWanted(withSwitch(wanted, base, path, on))
          }
        />
      ),
    })
  }

  const selectRow = <T extends string>({
    field,
    path,
    title,
    value,
    options,
    note,
    problem,
    back,
    onChange,
  }: {
    field?: Field
    path: readonly string[]
    title: string
    value: T
    options: readonly { value: T; label: string }[]
    note?: ReactNode
    problem?: string | false
    /** In place of the subscription's value and its way back. */
    back?: ReactNode
    onChange: (value: T) => void
  }) => {
    const id = `cfg-${path.join('-')}`
    const message = problem || (field && refused[field])
    return row({
      id,
      title,
      problem: message,
      note,
      back: back === undefined ? changedAt(path) : back,
      labelled: false,
      control: (describedBy) => (
        <Select
          className="cfg-select"
          value={value}
          displayEmpty
          disabled={saving}
          labelId={`${id}-label`}
          IconComponent={UpDown}
          input={<InputBase />}
          inputProps={{ id, 'aria-describedby': describedBy }}
          SelectDisplayProps={
            { 'aria-invalid': message ? true : undefined } as object
          }
          MenuProps={{
            anchorOrigin: { vertical: 'bottom', horizontal: 'right' },
            transformOrigin: { vertical: 'top', horizontal: 'right' },
          }}
          onChange={(event) => {
            onChange(event.target.value as T)
            if (field) setRefused(({ [field]: _, ...rest }) => rest)
          }}
        >
          {options.map((option) => (
            <MenuItem key={option.value} value={option.value}>
              {option.label}
            </MenuItem>
          ))}
        </Select>
      ),
    })
  }

  /** A value the type fixes: shown, not chosen. */
  const fixedRow = (id: string, title: string, value: string, note?: string) =>
    row({
      id,
      title,
      note,
      control: () => (
        <output id={id} className="cfg-fixed">
          {value}
        </output>
      ),
    })

  const network = networkOf(wanted)
  const sni = sniKey(wanted)
  const kind = kindOf(wanted)
  const security = securityOf(wanted)
  const choices = securityChoices(wanted)
  const reality = security === 'reality'
  const tlsOn = choices.length > 0 && security !== 'none'
  const securityName = (value: Security) =>
    value === 'none'
      ? t('home.abysse.serverSettings.fields.securityNone')
      : value === 'tls'
        ? 'TLS'
        : 'Reality'

  const fingerprintRow = () => {
    const subscription = valueAt(base, [FINGERPRINT])
    const value = valueAt(wanted, [FINGERPRINT])
    const profile = settings?.fingerprint ?? null
    // The subscription's choice reaches every TLS server but Reality's for «compatible».
    const profileApplies = !!profile && !(profile === 'compatible' && reality)
    const unusable =
      subscription === undefined ||
      subscription === null ||
      ['', 'none', 'random'].includes(text(subscription).trim().toLowerCase())
    const choice = fpExplicit ? text(value) : 'default'
    const known: string[] = [
      ...REALITY_FINGERPRINTS,
      ...(reality ? [] : [COMPATIBLE_FINGERPRINT]),
    ]
    const byDefault = profileApplies
      ? t('home.abysse.serverSettings.fields.fpProfile', {
          value: fingerprintName(t, profile),
        })
      : subscription === undefined || subscription === ''
        ? t('home.abysse.serverSettings.fields.fpSubscription')
        : t('home.abysse.serverSettings.fields.fpSubscriptionValue', {
            value: text(subscription),
          })
    const options = [
      { value: 'default', label: byDefault },
      ...known.map((name) => ({
        value: name,
        label:
          name === COMPATIBLE_FINGERPRINT
            ? t('home.abysse.serverSettings.fields.fpCompatible')
            : name,
      })),
      ...(fpExplicit && !known.includes(choice)
        ? [
            {
              value: choice,
              label:
                choice === COMPATIBLE_FINGERPRINT
                  ? t('home.abysse.serverSettings.fields.fpCompatible')
                  : choice || t('home.abysse.serverSettings.notes.notSet'),
            },
          ]
        : []),
    ]
    // What runs without a choice of its own, when Abysse fills in for the subscription.
    const abysseAdds = !fpExplicit && !profileApplies && reality && unusable
    const toDefault = () => {
      setFpExplicit(false)
      setWanted(withValue(wanted, [FINGERPRINT], subscription))
    }
    return selectRow({
      field: 'fingerprint',
      path: [FINGERPRINT],
      title: t('home.abysse.serverSettings.fields.fingerprint'),
      value: choice,
      options,
      problem: shownProblem('fingerprint'),
      note:
        abysseAdds &&
        t('home.abysse.serverSettings.notes.nowAbysse', { value: 'firefox' }),
      back: fpExplicit ? (
        <span className="cfg-was">
          {t('home.abysse.serverSettings.notes.byDefault', {
            value: byDefault,
          })}
          <span aria-hidden="true"> · </span>
          <button
            type="button"
            className="cfg-revert"
            disabled={saving}
            onClick={toDefault}
          >
            {t('home.abysse.serverSettings.notes.revert')}
          </button>
        </span>
      ) : null,
      onChange: (next) => {
        if (next === 'default') return toDefault()
        setFpExplicit(true)
        setWanted(withValue(wanted, [FINGERPRINT], next))
      },
    })
  }

  // Without a value of its own the switch shows what Abysse runs without an edit: the
  // subscription's, else on for Reality while the app-wide ML-KEM setting is on.
  const mlkemPath = ['reality-opts', MLKEM] as const
  const mlkemWanted = valueAt(wanted, mlkemPath)
  const mlkemBase = valueAt(base, mlkemPath)
  const mlkemByAbysse =
    mlkemBase === undefined && reality && verge?.abysse_reality_mlkem !== false
  const mlkemShown = mlkemWanted ?? mlkemBase ?? mlkemByAbysse

  /** A list of a few known values, and the server's own when it is none of them. */
  const choicesOf = (known: readonly string[], value: string, none: string) => [
    { value: '', label: none },
    ...known.map((item) => ({ value: item, label: item })),
    ...(value && !known.includes(value) ? [{ value, label: value }] : []),
  ]

  const labelRow = row({
    id: 'cfg-label',
    title: t('home.abysse.serverSettings.fields.label'),
    problem: shownProblem('label') || refused.label,
    note:
      labelLength(label) > LABEL_LIMIT - 16 &&
      `${labelLength(label)} / ${LABEL_LIMIT}`,
    back:
      label.trim() &&
      backTo(plainName, () => {
        setLabel('')
        setRefused(({ label: _, ...rest }) => rest)
      }),
    control: (describedBy) => (
      <input
        id="cfg-label"
        className="cfg-input"
        value={label}
        placeholder={plainName}
        disabled={saving}
        autoComplete="off"
        aria-describedby={describedBy}
        onChange={(event) => {
          setLabel(event.target.value)
          setRefused(({ label: _, ...rest }) => rest)
        }}
      />
    ),
  })

  const portProblem = shownProblem('port') || refused.port
  const portRow = row({
    id: 'cfg-port',
    title: t('home.abysse.serverSettings.fields.port'),
    problem: portProblem,
    back: changedAt(['port']),
    control: (describedBy) => (
      <input
        id="cfg-port"
        className="cfg-input"
        value={portText}
        placeholder={t('home.abysse.serverSettings.notes.notSet')}
        disabled={saving}
        inputMode="numeric"
        autoComplete="off"
        aria-invalid={portProblem ? true : undefined}
        aria-describedby={describedBy}
        onChange={(event) => {
          const value = event.target.value
          setPortText(value)
          const entered = value.trim()
          setWanted(
            withValue(
              wanted,
              ['port'],
              /^\d+$/.test(entered) ? Number(entered) : entered || undefined,
            ),
          )
          setRefused(({ port: _, ...rest }) => rest)
        }}
      />
    ),
  })

  const secrets = secretKeys(wanted)
  const obfs = text(wanted.obfs)
  const protocolRows = [
    labelRow,
    textRow({
      field: 'server',
      path: ['server'],
      title: t('home.abysse.serverSettings.fields.server'),
      problem: shownProblem('server'),
    }),
    portRow,
    kind === 'hysteria2' &&
      textRow({
        path: ['ports'],
        title: t('home.abysse.serverSettings.fields.ports'),
        placeholder: t('home.abysse.serverSettings.fields.portsPlaceholder'),
      }),
    secrets.includes('uuid') &&
      textRow({
        path: ['uuid'],
        title: 'UUID',
        problem: shownProblem('uuid'),
        mono: true,
        secret: true,
      }),
    secrets.includes('password') &&
      textRow({
        path: ['password'],
        title: t('home.abysse.serverSettings.fields.password'),
        problem: shownProblem('password'),
        secret: true,
      }),
    kind === 'vless' &&
      selectRow({
        path: ['flow'],
        title: 'Flow',
        value: text(wanted.flow),
        options: choicesOf(
          visionAllowed(wanted) ? ['xtls-rprx-vision'] : [],
          text(wanted.flow),
          t('home.abysse.serverSettings.fields.flowNone'),
        ),
        note:
          !visionAllowed(wanted) &&
          t('home.abysse.serverSettings.fields.flowNeedsTls'),
        // A way back to Vision without TLS would bring the failure back: Encryption's way back
        // restores both.
        back:
          !visionAllowed(wanted) && isVision(base.flow) && visionAllowed(base)
            ? null
            : undefined,
        onChange: (next) => {
          setWanted(withValue(wanted, ['flow'], next || undefined))
          setFlowBack(undefined)
        },
      }),
    kind === 'hysteria2' &&
      selectRow({
        path: ['obfs'],
        title: t('home.abysse.serverSettings.fields.obfs'),
        value: obfs,
        options: choicesOf(
          ['salamander'],
          obfs,
          t('home.abysse.serverSettings.fields.obfsNone'),
        ),
        onChange: (next) =>
          setWanted(
            next
              ? withValue(wanted, ['obfs'], next)
              : withValue(
                  withValue(wanted, ['obfs'], undefined),
                  ['obfs-password'],
                  valueAt(base, ['obfs']) === undefined
                    ? undefined
                    : valueAt(base, ['obfs-password']),
                ),
          ),
      }),
    kind === 'hysteria2' &&
      obfs &&
      textRow({
        path: ['obfs-password'],
        title: t('home.abysse.serverSettings.fields.obfsPassword'),
        secret: true,
      }),
  ]

  const extraShown =
    extraDraft ??
    (Object.keys(xhttpExtraOf(wanted)).length
      ? dump(xhttpExtraOf(wanted), { lineWidth: -1, noRefs: true }).trimEnd()
      : '')
  const extraRow = row({
    id: 'cfg-xhttp-extra',
    title: t('home.abysse.serverSettings.fields.extra'),
    problem: extraProblem,
    block: true,
    back: same(xhttpExtraOf(base), xhttpExtraOf(wanted))
      ? null
      : backTo(
          Object.keys(xhttpExtraOf(base)).length
            ? t('home.abysse.serverSettings.notes.keys', {
                count: Object.keys(xhttpExtraOf(base)).length,
              })
            : t('home.abysse.serverSettings.notes.notSet'),
          () => {
            setWanted(withXhttpExtra(wanted, xhttpExtraOf(base)))
            setDrafts(({ [EXTRA]: _, ...rest }) => rest)
          },
        ),
    control: (describedBy) => (
      <textarea
        id="cfg-xhttp-extra"
        className="cfg-area"
        value={extraShown}
        rows={Math.min(10, Math.max(3, extraShown.split('\n').length + 1))}
        placeholder={'headers:\n  User-Agent: …'}
        disabled={saving}
        spellCheck={false}
        aria-invalid={extraProblem ? true : undefined}
        aria-describedby={describedBy}
        onChange={(event) => {
          const value = event.target.value
          setDrafts((now) => ({ ...now, [EXTRA]: value }))
          const { extra } = readExtra(value)
          if (extra) setWanted(withXhttpExtra(wanted, extra))
        }}
      />
    ),
  })

  const dropNetworkDrafts = () =>
    setDrafts((now) =>
      Object.fromEntries(
        Object.entries(now).filter(
          ([key]) => !/^(ws|grpc|h2|http|xhttp)-opts\./.test(key),
        ),
      ),
    )
  const networkRows = hasNetwork(wanted)
    ? [
        selectRow({
          field: 'network',
          path: ['network'],
          title: t('home.abysse.serverSettings.fields.network'),
          problem: shownProblem('network'),
          value: network,
          options: [
            ...NETWORKS.map((value) => ({ value: value as string, label: value })),
            ...((NETWORKS as readonly string[]).includes(network)
              ? []
              : [{ value: network, label: network }]),
          ],
          back:
            network === networkOf(base)
              ? null
              : backTo(networkOf(base), () => {
                  setWanted(withNetworkOf(wanted, base))
                  dropNetworkDrafts()
                }),
          onChange: (next) => {
            setWanted(withNetwork(wanted, base, next))
            dropNetworkDrafts()
          },
        }),
        ...(network === 'ws'
          ? [
              textRow({
                path: ['ws-opts', 'path'],
                title: t('home.abysse.serverSettings.fields.path'),
                placeholder: '/',
              }),
              textRow({
                path: ['ws-opts', 'headers', 'Host'],
                title: t('home.abysse.serverSettings.fields.host'),
              }),
            ]
          : []),
        ...(network === 'grpc'
          ? [
              textRow({
                path: ['grpc-opts', 'grpc-service-name'],
                title: t('home.abysse.serverSettings.fields.serviceName'),
              }),
            ]
          : []),
        ...(network === 'h2'
          ? [
              textRow({
                path: ['h2-opts', 'path'],
                title: t('home.abysse.serverSettings.fields.path'),
                placeholder: '/',
              }),
              textRow({
                path: ['h2-opts', 'host'],
                title: t('home.abysse.serverSettings.fields.hosts'),
                list: true,
              }),
            ]
          : []),
        ...(network === 'http'
          ? [
              textRow({
                path: ['http-opts', 'path'],
                title: t('home.abysse.serverSettings.fields.path'),
                placeholder: '/',
                first: true,
              }),
              textRow({
                path: ['http-opts', 'headers', 'Host'],
                title: t('home.abysse.serverSettings.fields.host'),
                first: true,
              }),
            ]
          : []),
        ...(network === 'xhttp'
          ? [
              textRow({
                path: ['xhttp-opts', 'host'],
                title: t('home.abysse.serverSettings.fields.host'),
              }),
              textRow({
                path: ['xhttp-opts', 'path'],
                title: t('home.abysse.serverSettings.fields.path'),
                placeholder: '/',
              }),
              selectRow({
                path: ['xhttp-opts', 'mode'],
                title: t('home.abysse.serverSettings.fields.mode'),
                value: text(valueAt(wanted, ['xhttp-opts', 'mode'])) || 'auto',
                options: XHTTP_MODES.map((value) => ({
                  value: value as string,
                  label: value,
                })),
                onChange: (next) =>
                  setWanted(
                    withValue(
                      wanted,
                      ['xhttp-opts', 'mode'],
                      next === 'auto' &&
                        valueAt(base, ['xhttp-opts', 'mode']) === undefined
                        ? undefined
                        : next,
                    ),
                  ),
              }),
              extraRow,
            ]
          : []),
      ]
    : []

  const securityBase = securityOf(base)
  const echOn = valueAt(wanted, ['ech-opts', 'enable']) === true
  const tlsRows = [
    choices.length > 1
      ? selectRow<Security>({
          path: ['security'],
          title: t('home.abysse.serverSettings.fields.security'),
          value: security,
          options: choices.map((value) => ({
            value,
            label: securityName(value),
          })),
          back:
            security === securityBase
              ? null
              : backTo(securityName(securityBase), () => {
                  setWanted(withSecurityOf(wanted, base, flowBack))
                  setFlowBack(undefined)
                  if (securityBase === 'none') setFpExplicit(false)
                }),
          onChange: (next) => {
            const after = withSecurity(wanted, base, next, flowBack)
            setWanted(after)
            if (next === 'none') {
              setFpExplicit(false)
              if (wanted.flow !== undefined && after.flow === undefined)
                setFlowBack(wanted.flow)
            } else setFlowBack(undefined)
          },
        })
      : fixedRow(
          'cfg-security',
          t('home.abysse.serverSettings.fields.security'),
          'TLS',
        ),
    ...(tlsOn
      ? [
          takesFingerprint(wanted) && fingerprintRow(),
          textRow({
            field: 'sni',
            path: [sni],
            title: 'SNI',
            problem: shownProblem('sni'),
          }),
          textRow({
            field: 'alpn',
            path: ['alpn'],
            title: 'ALPN',
            placeholder: 'h2, http/1.1',
            list: true,
          }),
        ]
      : []),
    ...(tlsOn && !reality
      ? [
          switchRow({
            path: ['skip-cert-verify'],
            title: t('home.abysse.serverSettings.fields.skipCert'),
            checked: wanted['skip-cert-verify'] === true,
            warning:
              wanted['skip-cert-verify'] === true &&
              t('home.abysse.serverSettings.fields.skipCertWarning'),
          }),
          textRow({
            path: ['fingerprint'],
            title: t('home.abysse.serverSettings.fields.certPin'),
            problem: shownProblem('certPin'),
            placeholder: t('home.abysse.serverSettings.notes.notSet'),
            mono: true,
          }),
          textRow({
            path: ['name-cert-verify'],
            title: t('home.abysse.serverSettings.fields.nameCertVerify'),
            placeholder: t('home.abysse.serverSettings.fields.nameCertVerifySni'),
          }),
          switchRow({
            path: ['ech-opts', 'enable'],
            title: 'ECH',
            checked: echOn,
            back: same(valueAt(base, ['ech-opts']), valueAt(wanted, ['ech-opts']))
              ? null
              : backTo(
                  shownValue(valueAt(base, ['ech-opts', 'enable']) === true),
                  () => {
                    setWanted(withExact(wanted, ['ech-opts'], base['ech-opts']))
                    setDrafts(({ 'ech-opts.config': _, ...rest }) => rest)
                  },
                ),
            onChange: (on) => {
              const next = withSwitch(wanted, base, ['ech-opts', 'enable'], on)
              setWanted(
                on
                  ? next
                  : withValue(
                      next,
                      ['ech-opts', 'config'],
                      valueAt(base, ['ech-opts', 'config']),
                    ),
              )
            },
          }),
          echOn &&
            textRow({
              path: ['ech-opts', 'config'],
              title: 'ECH ConfigList',
              placeholder: t('home.abysse.serverSettings.fields.echFromDns'),
              mono: true,
            }),
        ]
      : []),
  ]

  const realityRows = [
    textRow({
      field: 'publicKey',
      path: ['reality-opts', 'public-key'],
      title: t('home.abysse.serverSettings.fields.publicKey'),
      problem: shownProblem('publicKey'),
      keepEmpty: true,
      mono: true,
    }),
    textRow({
      path: ['reality-opts', 'short-id'],
      title: 'Short ID',
      mono: true,
    }),
    switchRow({
      path: mlkemPath,
      title: 'ML-KEM',
      checked: mlkemShown === true,
      note:
        mlkemWanted === undefined && mlkemByAbysse
          ? t('home.abysse.serverSettings.notes.abysseAdds')
          : undefined,
      onChange: (on) =>
        setWanted(
          withValue(
            wanted,
            mlkemPath,
            mlkemBase === undefined && on === mlkemByAbysse ? undefined : on,
          ),
        ),
    }),
  ]

  // Sharing gives what runs now under the name the interface shows, not the unsaved form.
  const sharedName = settings?.edit?.label || plainName
  const shared = settings ? shareLink(settings.current, sharedName) : null
  const link = shared && 'link' in shared ? shared.link : null
  const sharedYaml = () =>
    dump(
      { ...(settings?.current ?? {}), name: sharedName },
      { lineWidth: -1, noRefs: true },
    )
  const shareProblem = (problem: ShareProblem) =>
    problem === 'type'
      ? t('home.abysse.serverSettings.share.noLinkType', { type: kind })
      : problem === 'vmessReality'
        ? t('home.abysse.serverSettings.share.noLinkVmessReality')
        : problem === 'trojanReality'
          ? t('home.abysse.serverSettings.share.noLinkTrojanReality')
        : problem === 'ssPlugin'
          ? t('home.abysse.serverSettings.share.noLinkSsPlugin')
          : t('home.abysse.serverSettings.share.noLinkMissing')
  const copy = async (value: string) => {
    try {
      await writeText(value)
      showNotice.success('shared.feedback.notifications.common.copySuccess', 1500)
    } catch (failure) {
      showNotice.error(
        t('home.abysse.serverSettings.share.copyFailed', {
          message: failure instanceof Error ? failure.message : String(failure),
        }),
      )
    }
  }
  /** A row that does something: its name in the accent, an icon at its end. */
  const actionRow = ({
    id,
    title,
    icon,
    disabled,
    note,
    onClick,
  }: {
    id: string
    title: string
    icon: 'link' | 'copy' | 'qr'
    disabled?: boolean
    note?: string | false | null
    onClick: () => void
  }) => (
    <div className="cfg-item" key={id}>
      <button
        type="button"
        id={id}
        className="cfg-action"
        aria-disabled={disabled || undefined}
        aria-describedby={note ? `${id}-sub` : undefined}
        onClick={() => {
          if (!disabled) onClick()
        }}
      >
        <span>{title}</span>
        <OrbitaIcon name={icon} />
      </button>
      {note && (
        <div className="cfg-sub" id={`${id}-sub`}>
          <span>{note}</span>
        </div>
      )}
    </div>
  )

  const form = settings && (
    <div className="cfg">
      {section(
        'protocol',
        t('home.abysse.serverSettings.sections.protocol'),
        protocolRows,
        [
          t('home.abysse.serverSettings.fields.labelHint'),
          base.port === undefined &&
            (base['port-range'] !== undefined
              ? t('home.abysse.serverSettings.fields.portRange', {
                  range: text(base['port-range']),
                })
              : t('home.abysse.serverSettings.fields.portOptional')),
          kind === 'hysteria2' && t('home.abysse.serverSettings.fields.portsHint'),
        ],
      )}
      {networkRows.length > 0 &&
        section(
          'network',
          t('home.abysse.serverSettings.sections.network'),
          networkRows,
          [
            network === 'h2' && t('home.abysse.serverSettings.fields.listHint'),
            network === 'xhttp' && t('home.abysse.serverSettings.fields.extraHint'),
          ],
        )}
      {choices.length > 0 &&
        section('tls', 'TLS', tlsRows, [
          tlsOn && t('home.abysse.serverSettings.fields.alpnHint'),
          tlsOn && !reality && t('home.abysse.serverSettings.fields.certHint'),
        ])}
      {reality &&
        section(
          'reality',
          'Reality',
          realityRows,
          [t('home.abysse.serverSettings.fields.mlkemHint')],
        )}
      {section(
        'share',
        t('home.abysse.serverSettings.sections.share'),
        [
          actionRow({
            id: 'cfg-share-link',
            title: t('home.abysse.serverSettings.share.copyLink'),
            icon: 'link',
            disabled: !link,
            note: shared && 'problem' in shared && shareProblem(shared.problem),
            onClick: () => link && void copy(link),
          }),
          actionRow({
            id: 'cfg-share-yaml',
            title: t('home.abysse.serverSettings.share.copyYaml'),
            icon: 'copy',
            onClick: () => void copy(sharedYaml()),
          }),
          actionRow({
            id: 'cfg-share-qr',
            title: t('home.abysse.serverSettings.share.showQr'),
            icon: 'qr',
            disabled: !link || link.length > QR_LIMIT,
            note:
              !!link &&
              link.length > QR_LIMIT &&
              t('home.abysse.serverSettings.share.qrTooLong'),
            onClick: () => setQrOpen(true),
          }),
        ],
        [t('home.abysse.serverSettings.share.hint')],
      )}
    </div>
  )

  const shownName = (settings ? label.trim() : givenLabel) || plainName
  const labelled = shownName !== plainName

  return (
    <BaseDialog
      className="abysse-profile-dialog abysse-profile-form-dialog srv-dialog"
      open={open}
      title={
        <span className="cfg-title">
          <Flag code={declaredCountry(name)} size="md" />
          <span className="cfg-title-copy">
            <span className="cfg-sr">
              {t('home.abysse.serverSettings.title')}:{' '}
            </span>
            <span className="cfg-title-name" title={shownName}>
              {shownName}
            </span>
            {labelled && (
              <small className="cfg-title-real" title={name}>
                {plainName}
              </small>
            )}
          </span>
        </span>
      }
      contentSx={{ minHeight: 0 }}
      okBtn={
        saving ? t('home.abysse.serverSettings.saving') : t('shared.actions.save')
      }
      cancelBtn={t('shared.actions.cancel')}
      okDisabled={!settings || saving}
      disableOk={loaded.state === 'failed'}
      footerStart={
        hasEdit && (
          <Button
            variant="text"
            className="srv-revert-all"
            disabled={saving}
            onClick={() => void save('revert')}
          >
            {t('home.abysse.serverSettings.revertAll')}
          </Button>
        )
      }
      locked={saving}
      onOk={() => void save('form')}
      onCancel={onClose}
      onClose={onClose}
    >
      {loaded.state === 'loading' && (
        <div className="srv-state" role="status">
          <span className="spinner" />
        </div>
      )}
      {loaded.state === 'failed' && (
        <p role="alert" className="orbita-profile-error">
          {loaded.message}
        </p>
      )}
      {settings && (
        <>
          <ToggleButtonGroup
            className="srv-tabs"
            exclusive
            size="small"
            value={tab}
            aria-label={t('home.abysse.serverSettings.tabs.label')}
            onChange={(_, next: 'form' | 'yaml' | null) => {
              if (next) switchTab(next)
            }}
          >
            <ToggleButton value="form" disabled={saving}>
              {t('home.abysse.serverSettings.tabs.form')}
            </ToggleButton>
            <ToggleButton value="yaml" disabled={saving}>
              YAML
            </ToggleButton>
          </ToggleButtonGroup>
          {error && (
            <p role="alert" className="orbita-profile-error srv-alert">
              {error}
            </p>
          )}
          {tab === 'form' ? (
            form
          ) : (
            <div className="srv-yaml">
              <div className="srv-editor">
                <MonacoEditor
                  height="100%"
                  value={yaml}
                  language="yaml"
                  theme={themeMode === 'light' ? 'light' : 'vs-dark'}
                  loading={null}
                  onChange={(next) => {
                    setYaml(next ?? '')
                    setRefused({})
                  }}
                  options={{
                    automaticLayout: true,
                    tabSize: 2,
                    minimap: { enabled: false },
                    readOnly: saving,
                    scrollBeyondLastLine: false,
                    wordWrap: 'on',
                  }}
                />
              </div>
              {refused.yaml && (
                <p role="alert" className="srv-error">
                  {refused.yaml}
                </p>
              )}
            </div>
          )}
        </>
      )}
      <QrViewer
        open={qrOpen && !!link && link.length <= QR_LIMIT}
        value={link ?? ''}
        title={sharedName}
        onClose={() => setQrOpen(false)}
      />
    </BaseDialog>
  )
}
