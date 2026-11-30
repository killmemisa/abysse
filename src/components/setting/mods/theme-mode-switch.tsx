import {
  DarkModeOutlined,
  LightModeOutlined,
  SettingsBrightnessOutlined,
} from '@mui/icons-material'
import { ToggleButton, ToggleButtonGroup } from '@mui/material'
import { useTranslation } from 'react-i18next'

type ThemeValue = IVergeConfig['theme_mode']

interface Props {
  value?: ThemeValue
  onChange?: (value: ThemeValue) => void
}

export const ThemeModeSwitch = (props: Props) => {
  const { value, onChange } = props
  const { t } = useTranslation()

  const modes = [
    { value: 'light', icon: <LightModeOutlined /> },
    { value: 'dark', icon: <DarkModeOutlined /> },
    { value: 'system', icon: <SettingsBrightnessOutlined /> },
  ] as const

  return (
    <ToggleButtonGroup
      exclusive
      value={value}
      onChange={(_, mode: ThemeValue | null) => {
        if (mode) onChange?.(mode)
      }}
      size="small"
      aria-label={t('settings.components.verge.basic.fields.themeMode')}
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
          gap: 0.75,
          fontSize: 12,
          fontWeight: 500,
          textTransform: 'none',
          '& .MuiSvgIcon-root': { fontSize: 16 },
          '&.Mui-selected': {
            color: 'primary.main',
            bgcolor: 'action.selected',
          },
        },
      }}
    >
      {modes.map(({ value: mode, icon }) => (
        <ToggleButton key={mode} value={mode}>
          {icon}
          {t(`settings.sections.appearance.${mode}`)}
        </ToggleButton>
      ))}
    </ToggleButtonGroup>
  )
}
