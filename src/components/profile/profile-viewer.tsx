import './profile-dialog.css'

import {
  Box,
  Button,
  FormControl,
  InputAdornment,
  InputLabel,
  MenuItem,
  Select,
  styled,
  TextField,
} from '@mui/material'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { useLockFn } from 'ahooks'
import {
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type Ref,
} from 'react'
import { Controller, useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'

import { BaseDialog, Switch } from '@/components/base'
import { useProfiles } from '@/hooks/use-profiles'
import { useVerge } from '@/hooks/use-verge'
import {
  createProfile,
  getSubscriptionHwid,
  patchProfile,
} from '@/services/cmds'
import { mutate } from '@/services/mutate'
import { showNotice, subscriptionErrorKey } from '@/services/notice-service'
import { useQuery } from '@/services/query-client'
import { isValidUrl } from '@/utils/network'
import {
  getSubscriptionInterval,
  subscriptionIntervals,
} from '@/utils/subscription-interval'
import { version } from '@root/package.json'

import { FileInput } from './file-input'
import { profileFailure } from './profile-feedback'

interface Props {
  onChange: (isActivating?: boolean) => void
}

type ProfileType = 'remote' | 'local'
export interface ProfileViewerRef {
  create: (type?: ProfileType) => void
  edit: (item: IProfileItem) => void
}

type ProfileViewerProps = Props & { ref?: Ref<ProfileViewerRef> }
type ProfileForm = {
  type: ProfileType
  uid: string | null
  name: string
  desc: string
  url: string
  file: string
  option: IProfileOption
}

const emptyProfile: ProfileForm = {
  type: 'remote',
  uid: null,
  name: '',
  desc: '',
  url: '',
  file: '',
  option: { allow_auto_update: true },
}

// The form and its dialog mount on the first request instead of with the page;
// the request runs before that frame is painted.
export function ProfileViewer({ onChange, ref }: ProfileViewerProps) {
  const dialogRef = useRef<ProfileViewerRef>(null)
  const pendingRef = useRef<((viewer: ProfileViewerRef) => void) | null>(null)
  const [mounted, setMounted] = useState(false)
  const run = (request: (viewer: ProfileViewerRef) => void) => {
    if (dialogRef.current) request(dialogRef.current)
    else {
      pendingRef.current = request
      setMounted(true)
    }
  }
  useImperativeHandle(ref, () => ({
    create: (type) => run((viewer) => viewer.create(type)),
    edit: (item) => run((viewer) => viewer.edit(item)),
  }))
  useLayoutEffect(() => {
    const request = pendingRef.current
    if (!mounted || !request || !dialogRef.current) return
    pendingRef.current = null
    request(dialogRef.current)
  }, [mounted])
  return mounted ? (
    <ProfileViewerDialog ref={dialogRef} onChange={onChange} />
  ) : null
}

function ProfileViewerDialog({ onChange, ref }: ProfileViewerProps) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [openType, setOpenType] = useState<'new' | 'file' | 'edit'>('new')
  const [loading, setLoading] = useState(false)
  const [file, setFile] = useState<File | null>(null)
  const [failure, setFailure] = useState('')
  const { profiles } = useProfiles()
  const { verge } = useVerge()
  const interval = getSubscriptionInterval(verge)
  const intervalOption = subscriptionIntervals.find(
    (item) => item.minutes === interval,
  )
  const {
    control,
    watch,
    setValue,
    reset,
    handleSubmit,
    getValues,
    formState: { dirtyFields },
  } = useForm<ProfileForm>({ defaultValues: emptyProfile })

  useImperativeHandle(ref, () => ({
    create: (type = 'remote') => {
      reset({ ...emptyProfile, type })
      setFile(null)
      setFailure('')
      setOpenType(type === 'local' ? 'file' : 'new')
      setOpen(true)
    },
    edit: (item) => {
      reset({
        type: item.type === 'local' ? 'local' : 'remote',
        uid: item.uid,
        name: item.name ?? '',
        desc: item.desc ?? '',
        url: item.url ?? '',
        file: item.file ?? '',
        option: { ...item.option },
      })
      setFile(null)
      setFailure('')
      setOpenType('edit')
      setOpen(true)
    },
  }))

  const handleOk = useLockFn(
    handleSubmit(async (form) => {
      setLoading(true)
      setFailure('')
      try {
        const isRemote = form.type === 'remote'
        const url = form.url.trim()
        if (isRemote && !isValidUrl(url)) {
          throw new Error(t('profiles.page.feedback.errors.invalidUrl'))
        }
        if (!isRemote && openType === 'file' && !file) {
          throw new Error(t('profiles.components.fileInput.chooseFile'))
        }
        if (!isRemote && file && !/\.ya?ml$/i.test(file.name)) {
          throw new Error(t('profiles.page.feedback.errors.onlyYaml'))
        }

        const option = { ...form.option }
        if (isRemote) {
          option.timeout_seconds = option.timeout_seconds
            ? Number(option.timeout_seconds)
            : undefined
          if (option.user_agent === '') option.user_agent = undefined
        }
        const item = {
          type: form.type,
          name: form.name.trim() || `${form.type} file`,
          desc: form.desc,
          ...(isRemote ? { url, option } : {}),
        }
        if (openType === 'edit') {
          const uid = form.uid
          if (!uid)
            throw new Error(t('profiles.modals.profileForm.errors.uidMissing'))
          // The backend replaces option as a whole, including the linked profile extensions.
          const latest = profiles?.items?.find((profile) => profile.uid === uid)
          const changedOptions = Object.keys(
            dirtyFields.option ?? {},
          ) as (keyof IProfileOption)[]
          const patch = {
            ...(dirtyFields.type && { type: item.type }),
            ...(dirtyFields.name && { name: item.name }),
            ...(dirtyFields.desc && { desc: item.desc }),
            ...(isRemote && (dirtyFields.url || dirtyFields.type) && { url }),
            ...(isRemote &&
              changedOptions.length > 0 && {
                option: {
                  ...(latest?.option ?? form.option),
                  ...Object.fromEntries(
                    changedOptions.map((key) => [key, option[key]]),
                  ),
                },
              }),
          }
          if (!Object.keys(patch).length) {
            setOpen(false)
            return
          }
          await mutate(() => patchProfile(uid, patch), {
            id: `patch-profile:${uid}`,
            errorNotice: false,
          })
        } else {
          const yaml = !isRemote && file ? await file.text() : null
          await mutate(() => createProfile(item, yaml), {
            id: 'create-profile',
            errorNotice: false,
          })
        }
        setOpen(false)
        onChange(openType === 'edit' && profiles?.current === form.uid)
      } catch (error) {
        const key = subscriptionErrorKey(error)
        const safe = profileFailure(error)
        const detail = typeof safe === 'string' ? safe : safe.detail
        setFailure(
          key
            ? t(key)
            : [t('profiles.modals.profileForm.errors.saveFailed'), detail]
                .filter(Boolean)
                .join(' · '),
        )
      } finally {
        setLoading(false)
      }
    }),
  )

  const handleClose = () => {
    if (!loading) setOpen(false)
  }

  const text = {
    fullWidth: true,
    size: 'small',
    margin: 'none',
    variant: 'outlined',
    autoComplete: 'off',
    autoCorrect: 'off',
  } as const

  const formType = watch('type')
  const isRemote = formType === 'remote'
  const isLocal = formType === 'local'
  const hwid = useQuery({
    queryKey: 'subscription-hwid',
    queryFn: getSubscriptionHwid,
    enabled: open && isRemote,
    retry: false,
  })

  return (
    <BaseDialog
      className="abysse-profile-dialog abysse-profile-form-dialog"
      open={open}
      title={
        openType !== 'edit'
          ? t('profiles.modals.profileForm.title.create')
          : t('profiles.modals.profileForm.title.edit')
      }
      contentSx={{ minHeight: 0 }}
      okBtn={t('shared.actions.save')}
      cancelBtn={t('shared.actions.cancel')}
      onClose={handleClose}
      onCancel={handleClose}
      onOk={handleOk}
      loading={loading}
    >
      <Box
        component="fieldset"
        disabled={loading}
        className="abysse-profile-fields"
      >
        {failure && (
          <p role="alert" className="abysse-field-wide orbita-profile-error">
            {failure}
          </p>
        )}
        <Controller
          name="type"
          control={control}
          render={({ field }) => (
            <FormControl size="small" fullWidth>
              <InputLabel id="profile-type-label">
                {t('profiles.modals.profileForm.fields.type')}
              </InputLabel>
              <Select
                {...field}
                disabled={openType === 'file'}
                labelId="profile-type-label"
                autoFocus
                label={t('profiles.modals.profileForm.fields.type')}
              >
                <MenuItem value="remote">
                  {t('profiles.modals.profileForm.types.remote')}
                </MenuItem>
                <MenuItem value="local">
                  {t('profiles.modals.profileForm.types.local')}
                </MenuItem>
              </Select>
            </FormControl>
          )}
        />

        <Controller
          name="name"
          control={control}
          render={({ field }) => (
            <TextField {...text} {...field} label={t('shared.labels.name')} />
          )}
        />

        <Controller
          name="desc"
          control={control}
          render={({ field }) => (
            <TextField
              {...text}
              {...field}
              className="abysse-field-wide"
              label={t('profiles.modals.profileForm.fields.description')}
            />
          )}
        />

        {isLocal && openType !== 'edit' && (
          <FileInput
            file={file}
            onChange={(next) => {
              const name = getValues('name')
              if (next && (!name || name === file?.name))
                setValue('name', next.name)
              setFile(next)
              setFailure('')
            }}
          />
        )}
        {isLocal && openType === 'edit' && getValues('file') && (
          <TextField
            {...text}
            label={t('profiles.page.abysse.local')}
            value={getValues('file')}
            slotProps={{ input: { readOnly: true } }}
          />
        )}

        {isRemote && (
          <>
            <Controller
              name="url"
              control={control}
              render={({ field }) => (
                <TextField
                  {...text}
                  {...field}
                  multiline
                  maxRows={3}
                  className="abysse-field-wide"
                  label={t(
                    'profiles.modals.profileForm.fields.subscriptionUrl',
                  )}
                />
              )}
            />

            <Controller
              name="option.user_agent"
              control={control}
              render={({ field }) => (
                <TextField
                  {...text}
                  {...field}
                  className="abysse-field-wide"
                  placeholder={`abysse/${version}`}
                  label={t('profiles.modals.profileForm.fields.userAgent')}
                />
              )}
            />

            <Controller
              name="option.timeout_seconds"
              control={control}
              render={({ field }) => (
                <TextField
                  {...text}
                  {...field}
                  type="number"
                  placeholder="20"
                  label={t('profiles.modals.profileForm.fields.httpTimeout')}
                  slotProps={{
                    htmlInput: { min: 1, step: 1 },
                    input: {
                      endAdornment: (
                        <InputAdornment position="end">
                          {t('shared.units.seconds')}
                        </InputAdornment>
                      ),
                    },
                  }}
                />
              )}
            />
            <TextField
              {...text}
              value={
                intervalOption
                  ? t(intervalOption.label)
                  : `${interval} ${t('settings.subscriptionUpdates.minutes')}`
              }
              disabled={verge?.abysse_subscription_auto_update === false}
              label={t('profiles.modals.profileForm.fields.updateInterval')}
              helperText={t(
                verge?.abysse_subscription_auto_update === false
                  ? 'settings.subscriptionUpdates.disabled'
                  : 'settings.subscriptionUpdates.managed',
              )}
              slotProps={{
                input: {
                  readOnly: true,
                },
              }}
            />
            <Controller
              name="option.danger_accept_invalid_certs"
              control={control}
              render={({ field }) => (
                <StyledBox>
                  <InputLabel htmlFor="profile-invalid-certs">
                    {t('profiles.modals.profileForm.fields.acceptInvalidCerts')}
                  </InputLabel>
                  <Switch
                    id="profile-invalid-certs"
                    {...field}
                    checked={!!field.value}
                    color="primary"
                  />
                </StyledBox>
              )}
            />

            <Controller
              name="option.allow_auto_update"
              control={control}
              render={({ field }) => (
                <StyledBox>
                  <InputLabel htmlFor="profile-auto-update">
                    {t('profiles.modals.profileForm.fields.allowAutoUpdate')}
                  </InputLabel>
                  <Switch
                    id="profile-auto-update"
                    checked={field.value ?? true}
                    {...field}
                    color="primary"
                  />
                </StyledBox>
              )}
            />
            <div className="abysse-field-wide orbita-profile-hwid">
              <div>
                <strong>HWID</strong>
                <span>
                  {hwid.data ||
                    (hwid.error
                      ? t('settings.subscriptionUpdates.hwidUnavailable')
                      : '—')}
                </span>
              </div>
              <Button
                variant="outlined"
                disabled={!hwid.data}
                onClick={async () => {
                  if (!hwid.data) return
                  try {
                    await writeText(hwid.data)
                    showNotice.success(
                      'shared.feedback.notifications.copySuccess',
                    )
                  } catch (error) {
                    showNotice.error(profileFailure(error))
                  }
                }}
              >
                {t('settings.subscriptionUpdates.copyHwid')}
              </Button>
              <small>
                {t('settings.sections.system.fields.subscriptionHwid')} ·{' '}
                {verge
                  ? t(
                      verge.abysse_hwid === false
                        ? 'shared.statuses.disabled'
                        : 'shared.statuses.enabled',
                    )
                  : '—'}
              </small>
              <small>
                {t('settings.sections.system.tooltips.subscriptionHwid')}
              </small>
            </div>
          </>
        )}
      </Box>
    </BaseDialog>
  )
}

const StyledBox = styled(Box)(({ theme }) => ({
  gridColumn: '1 / -1',
  padding: '14px 0',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 20,
  borderBottom: `1px solid ${theme.palette.divider}`,
  '&:last-child': { borderBottom: 0 },
  '& .MuiInputLabel-root': {
    fontSize: 14,
    whiteSpace: 'normal',
    color: theme.palette.text.secondary,
  },
  '& .MuiSwitch-root': { flexShrink: 0 },
}))
