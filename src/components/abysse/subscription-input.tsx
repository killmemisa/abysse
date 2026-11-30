import { useTranslation } from 'react-i18next'

import { StudioIcon } from './studio-icon'

import './subscription-input.css'

interface Props {
  value: string
  onChange: (value: string) => void
  onPaste: () => void
  onSubmit: () => void
  disabled?: boolean
  loading?: boolean
  readOnly?: boolean
  autoFocus?: boolean
  submitLabel?: string
}

export function SubscriptionInput({
  value,
  onChange,
  onPaste,
  onSubmit,
  disabled = false,
  loading = false,
  readOnly = false,
  autoFocus = false,
  submitLabel,
}: Props) {
  const { t } = useTranslation()
  const label = submitLabel ?? t('profiles.page.importForm.actions.add')
  return (
    <form
      className="abysse-profile-import"
      onSubmit={(event) => {
        event.preventDefault()
        if (!disabled && !loading && (readOnly || value.trim())) onSubmit()
      }}
    >
      <div className="abysse-profile-input-shell">
        <StudioIcon className="abysse-profile-input-mark" name="profiles" />
        <input
          value={value}
          onChange={(event) => onChange(event.target.value)}
          aria-label={t('profiles.page.importForm.placeholder')}
          placeholder={t('profiles.page.importForm.placeholder')}
          autoComplete="off"
          spellCheck={false}
          autoFocus={autoFocus}
          disabled={disabled || loading || readOnly}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && event.nativeEvent.isComposing)
              event.preventDefault()
          }}
        />
        {!readOnly && (
          <div className="abysse-profile-input-actions">
            <button
              type="button"
              title={t('profiles.page.importForm.actions.paste')}
              aria-label={t('profiles.page.importForm.actions.paste')}
              disabled={disabled || loading}
              onClick={onPaste}
            >
              <StudioIcon name="clipboard" />
            </button>
          </div>
        )}
      </div>
      <button
        type="submit"
        className="abysse-profile-import-submit"
        disabled={disabled || loading || (!readOnly && !value.trim())}
        aria-busy={loading}
        title={label}
        aria-label={label}
      >
        {loading ? (
          <span className="abysse-ping-spinner" />
        ) : (
          <StudioIcon name={readOnly ? 'connections' : 'plus'} />
        )}
        <span>{label}</span>
      </button>
    </form>
  )
}
