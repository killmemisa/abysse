import './profile-dialog.css'
import '@/components/orbita/home/server-tools.css'

import { Button, FormControlLabel, Radio, RadioGroup } from '@mui/material'
import { useLockFn } from 'ahooks'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { BaseDialog } from '@/components/base'
import {
  resetServerEdits,
  setProfileFingerprint,
  type ProfileFingerprint,
} from '@/services/cmds'
import { mutate } from '@/services/mutate'
import { showNotice } from '@/services/notice-service'

import { FINGERPRINT_LABELS as LABELS } from './fingerprint-names'

type Choice = ProfileFingerprint | 'subscription'
const CHOICES = ['subscription', 'firefox', 'safari', 'compatible'] as const
const HINTS = {
  subscription: 'profiles.modals.fingerprint.subscriptionHint',
  firefox: 'profiles.modals.fingerprint.firefoxHint',
  safari: null,
  compatible: 'profiles.modals.fingerprint.compatibleHint',
} as const

interface Props {
  open: boolean
  item: IProfileItem
  onClose: () => void
}

/** One TLS fingerprint for every server of a subscription, and a reset of its server edits. */
export function FingerprintDialog({ open, item, onClose }: Props) {
  const { t } = useTranslation()
  const saved: Choice = item.fingerprint ?? 'subscription'
  const [choice, setChoice] = useState<Choice>(saved)
  const [wasOpen, setWasOpen] = useState(open)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [confirm, setConfirm] = useState(false)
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
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) {
      setChoice(saved)
      setError('')
      setConfirm(false)
    }
  }
  const uid = item.uid ?? ''
  const edits = Object.keys(item.servers ?? {}).length
  const name = item.name || item.uid

  // A running subscription waits for the core to accept the new config; the old one stays otherwise.
  const apply = async (
    invoke: () => ReturnType<typeof setProfileFingerprint>,
    done: string,
  ) => {
    const session = sessionRef.current
    setSaving(true)
    setError('')
    try {
      const result = await mutate(invoke, {
        id: `server-edit:${uid}`,
        errorNotice: false,
        revalidate: [['getProfiles'], ['getServerMarks']],
      })
      if (session !== sessionRef.current) return false
      if (!result.ok) setError(t('profiles.modals.fingerprint.busy'))
      else if (result.value.status === 'invalid')
        setError(
          t('profiles.modals.fingerprint.coreRejected', {
            message: result.value.message,
          }),
        )
      else if (result.value.status !== 'valid')
        setError(t('profiles.modals.fingerprint.busy'))
      else {
        showNotice.success(done)
        return true
      }
    } catch (failure) {
      if (session !== sessionRef.current) return false
      setError(
        typeof failure === 'object' && failure && 'detail' in failure
          ? String((failure as { detail: unknown }).detail)
          : String(failure),
      )
    } finally {
      setSaving(false)
    }
    return false
  }
  const save = useLockFn(async () => {
    if (choice === saved) return onClose()
    const ok = await apply(
      () =>
        setProfileFingerprint(
          uid,
          choice === 'subscription' ? null : choice,
        ),
      t('profiles.modals.fingerprint.saved'),
    )
    if (ok) onClose()
  })
  const reset = useLockFn(async () => {
    const ok = await apply(
      () => resetServerEdits(uid),
      t('profiles.modals.fingerprint.resetDone'),
    )
    if (ok) setConfirm(false)
  })

  return (
    <>
      <BaseDialog
        className="abysse-profile-dialog abysse-profile-form-dialog fp-dialog"
        open={open}
        title={t('profiles.modals.fingerprint.title')}
        okBtn={saving ? t('home.abysse.serverSettings.saving') : t('shared.actions.save')}
        cancelBtn={t('shared.actions.cancel')}
        okDisabled={saving}
        footerStart={
          edits > 0 && (
            <Button
              variant="text"
              className="srv-revert-all"
              disabled={saving}
              onClick={() => setConfirm(true)}
            >
              {t('profiles.modals.fingerprint.resetEdits', { count: edits })}
            </Button>
          )
        }
        locked={saving}
        onOk={() => void save()}
        onCancel={onClose}
        onClose={onClose}
      >
        <RadioGroup
          className="fp-choices"
          value={choice}
          aria-label={t('profiles.modals.fingerprint.choices')}
          onChange={(_, value) => setChoice(value as Choice)}
        >
          {CHOICES.map((value) => (
            <FormControlLabel
              key={value}
              value={value}
              disabled={saving}
              className={`fp-choice${choice === value ? ' is-chosen' : ''}`}
              control={<Radio size="small" />}
              label={
                <span className="fp-copy">
                  <strong>{t(LABELS[value])}</strong>
                  {HINTS[value] && <small>{t(HINTS[value])}</small>}
                </span>
              }
            />
          ))}
        </RadioGroup>
        <p className="fp-tip">{t('profiles.modals.fingerprint.tip')}</p>
        {error && (
          <p role="alert" className="orbita-profile-error">
            {error}
          </p>
        )}
      </BaseDialog>
      <BaseDialog
        className="abysse-profile-dialog abysse-profile-confirm-dialog"
        open={confirm}
        title={t('profiles.modals.fingerprint.resetTitle')}
        okBtn={t('shared.actions.confirm')}
        cancelBtn={t('shared.actions.cancel')}
        okDisabled={saving}
        locked={saving}
        onOk={() => void reset()}
        onCancel={() => setConfirm(false)}
        onClose={() => setConfirm(false)}
      >
        <p className="fp-confirm">
          {t('profiles.modals.fingerprint.resetText', { name, count: edits })}
        </p>
        {error && confirm && (
          <p role="alert" className="orbita-profile-error">
            {error}
          </p>
        )}
      </BaseDialog>
    </>
  )
}
