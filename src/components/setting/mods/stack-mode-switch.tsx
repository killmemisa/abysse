import { ToggleButton, ToggleButtonGroup } from '@mui/material'

interface Props {
  value?: string
  onChange?: (value: string) => void
}

export const StackModeSwitch = (props: Props) => {
  const { value, onChange } = props

  return (
    <ToggleButtonGroup
      exclusive
      value={value?.toLowerCase()}
      onChange={(_, mode: string | null) => {
        if (mode) onChange?.(mode)
      }}
      size="small"
      aria-label="TUN stack"
      sx={{
        p: '3px',
        border: '1px solid',
        borderColor: 'divider',
        borderRadius: '9px',
        bgcolor: 'background.default',
        '& .MuiToggleButtonGroup-grouped': {
          border: 0,
          borderRadius: '9px',
          m: 0,
          px: 1.25,
          py: 0.75,
          fontSize: 12,
          fontWeight: 500,
          textTransform: 'none',
          '&.Mui-selected': {
            color: 'primary.main',
            bgcolor: 'action.selected',
          },
        },
      }}
    >
      {['System', 'gVisor', 'Mixed', 'Mips'].map((mode) => (
        <ToggleButton key={mode} value={mode.toLowerCase()}>
          {mode}
        </ToggleButton>
      ))}
    </ToggleButtonGroup>
  )
}
