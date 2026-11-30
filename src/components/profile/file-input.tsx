import { Box, Button, Typography } from '@mui/material'
import { useRef } from 'react'
import { useTranslation } from 'react-i18next'

interface Props {
  file: File | null
  onChange: (file: File | null) => void
}

export function FileInput({ file, onChange }: Props) {
  const { t } = useTranslation()
  const inputRef = useRef<HTMLInputElement>(null)
  return (
    <Box className="abysse-field-wide abysse-profile-file">
      <Button variant="outlined" onClick={() => inputRef.current?.click()}>
        {t('profiles.components.fileInput.chooseFile')}
      </Button>
      <input
        hidden
        type="file"
        accept=".yaml,.yml"
        aria-label={t('profiles.components.fileInput.chooseFile')}
        ref={inputRef}
        onChange={(event) => onChange(event.currentTarget.files?.[0] ?? null)}
      />
      <Typography noWrap>{file?.name}</Typography>
    </Box>
  )
}
