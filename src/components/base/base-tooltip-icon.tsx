import {
  Tooltip,
  IconButton,
  IconButtonProps,
  SvgIconProps,
} from '@mui/material'

import { StudioIcon } from '@/components/abysse/studio-icon'

interface Props extends IconButtonProps {
  title?: string
  icon?: React.ElementType<SvgIconProps>
}

export const TooltipIcon: React.FC<Props> = (props: Props) => {
  const { title = '', icon: Icon, children, className, ...restProps } = props
  // Without an action it only explains: the theme keeps it quieter.
  const hint = !restProps.onClick

  return (
    <Tooltip title={title} placement="top">
      <IconButton
        color="inherit"
        size="small"
        aria-label={title}
        className={
          [hint && 'tip-hint', className].filter(Boolean).join(' ') ||
          undefined
        }
        {...restProps}
      >
        {children ??
          (Icon ? (
            <Icon fontSize="inherit" style={{ cursor: 'pointer' }} />
          ) : (
            <StudioIcon name="info" />
          ))}
      </IconButton>
    </Tooltip>
  )
}
