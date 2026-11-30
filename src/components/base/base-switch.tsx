import { default as MuiSwitch, type SwitchProps } from '@mui/material/Switch'

export function Switch(props: SwitchProps) {
  return <MuiSwitch disableRipple {...props} />
}
