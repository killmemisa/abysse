import {
  Box,
  IconButton,
  ListItem,
  ListItemText,
  alpha,
  styled,
} from '@mui/material'
import { useTranslation } from 'react-i18next'

import { StudioIcon } from '@/components/abysse/studio-icon'

interface Props {
  type: 'prepend' | 'original' | 'delete' | 'append'
  ruleRaw: string
  onDelete: () => void
  onPrepend?: () => void
  onAppend?: () => void
}

export const RuleItem = (props: Props) => {
  const { t } = useTranslation()
  const { type, ruleRaw, onDelete, onPrepend, onAppend } = props
  const isSortable = type === 'prepend' || type === 'append'
  const rule = ruleRaw.replace(',no-resolve', '')

  const ruleType = rule.match(/^[^,]+/)?.[0] ?? ''
  const proxyPolicy = rule.match(/[^,]+$/)?.[0] ?? ''
  const ruleContent = rule.slice(ruleType.length + 1, -proxyPolicy.length - 1)

  return (
    <ListItem
      className="abysse-profile-entry"
      dense
      sx={({ palette }) => ({
        position: 'relative',
        background:
          type === 'original'
            ? palette.background.paper
            : type === 'delete'
              ? alpha(palette.error.main, 0.08)
              : alpha(palette.primary.main, 0.08),
        border: `1px solid ${type === 'delete' ? alpha(palette.error.main, 0.3) : palette.divider}`,
        height: '100%',
        borderRadius: '9px',
        padding: '8px 12px',
        gap: '8px',
        '& > .MuiIconButton-root': { width: 32, height: 32, flexShrink: 0 },
        '& > .MuiIconButton-root svg': { width: 18, height: 18 },
      })}
    >
      <ListItemText
        data-sortable-handle
        sx={{
          cursor: isSortable ? 'move' : undefined,
          minWidth: 0,
          flex: 1,
          my: 0,
        }}
        primary={
          <StyledPrimary
            className="abysse-rule-content"
            title={ruleContent || '-'}
            sx={{ textDecoration: type === 'delete' ? 'line-through' : '' }}
          >
            {ruleContent || '-'}
          </StyledPrimary>
        }
        secondary={
          <ListItemTextChild
            sx={{
              width: '100%',
              overflow: 'hidden',
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
              pt: '2px',
            }}
          >
            <Box component="span" sx={{ flexShrink: 0 }}>
              <StyledTypeBox>{ruleType}</StyledTypeBox>
            </Box>
            <StyledSubtitle
              title={proxyPolicy}
              sx={{ color: 'text.secondary' }}
            >
              {proxyPolicy}
            </StyledSubtitle>
          </ListItemTextChild>
        }
        slotProps={{
          secondary: {
            sx: {
              display: 'flex',
              alignItems: 'center',
              color: 'text.secondary',
            },
          },
        }}
      />
      {type === 'prepend' && (
        <IconButton
          onClick={onAppend}
          title={t('rules.modals.editor.form.actions.appendRule')}
          aria-label={t('rules.modals.editor.form.actions.appendRule')}
        >
          <StudioIcon name="moveBottom" />
        </IconButton>
      )}
      {type === 'append' && (
        <IconButton
          onClick={onPrepend}
          title={t('rules.modals.editor.form.actions.prependRule')}
          aria-label={t('rules.modals.editor.form.actions.prependRule')}
        >
          <StudioIcon name="moveTop" />
        </IconButton>
      )}
      <IconButton
        onClick={onDelete}
        title={t(
          type === 'delete'
            ? 'profiles.components.editor.restore'
            : 'shared.actions.delete',
        )}
        aria-label={t(
          type === 'delete'
            ? 'profiles.components.editor.restore'
            : 'shared.actions.delete',
        )}
      >
        {type === 'delete' ? (
          <StudioIcon name="undo" />
        ) : (
          <StudioIcon name="trash" />
        )}
      </IconButton>
    </ListItem>
  )
}

const StyledPrimary = styled('div')`
  font-size: 14px;
  font-weight: 600;
  line-height: 1.5;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
`

const StyledSubtitle = styled('span')`
  font-size: 14px;
  overflow: hidden;
  color: text.secondary;
  text-overflow: ellipsis;
  white-space: nowrap;
`

const ListItemTextChild = styled('span')`
  display: block;
`

const StyledTypeBox = styled(ListItemTextChild)(({ theme }) => ({
  display: 'inline-block',
  border: `1px solid ${theme.palette.divider}`,
  borderColor: alpha(theme.palette.primary.main, 0.5),
  color: alpha(theme.palette.primary.main, 0.8),
  borderRadius: '9px',
  fontSize: 11,
  padding: '0 4px',
  lineHeight: 1.5,
}))
