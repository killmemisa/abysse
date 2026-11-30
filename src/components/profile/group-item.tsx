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
import { useIconCache } from '@/hooks/use-icon-cache'
interface Props {
  type: 'prepend' | 'original' | 'delete' | 'append'
  group: IProxyGroupConfig
  onDelete: () => void
}

export const GroupItem = (props: Props) => {
  const { t } = useTranslation()
  const { type, group, onDelete } = props
  const isSortable = type === 'prepend' || type === 'append'

  const iconCachePath = useIconCache({
    icon: group.icon,
    cacheKey: group.name.replaceAll(' ', ''),
  })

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
      })}
    >
      {/* The window never fetches a subscription's address itself. */}
      {group?.icon?.trim().startsWith('http') && iconCachePath !== '' && (
        <img
          alt={group.name}
          src={iconCachePath}
          width="32px"
          style={{ marginRight: '12px', borderRadius: '9px' }}
        />
      )}
      {group?.icon?.trim().startsWith('data') && (
        <img
          alt={group.name}
          src={group.icon}
          width="32px"
          style={{ marginRight: '12px', borderRadius: '9px' }}
        />
      )}
      {group?.icon?.trim().startsWith('<svg') && (
        <img
          alt={group.name}
          src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(group.icon)}`}
          width="32px"
          style={{ marginRight: '12px', borderRadius: '9px' }}
        />
      )}
      <ListItemText
        data-sortable-handle
        sx={{ cursor: isSortable ? 'move' : undefined }}
        primary={
          <StyledPrimary
            title={group.name}
            sx={{ textDecoration: type === 'delete' ? 'line-through' : '' }}
          >
            {group.name}
          </StyledPrimary>
        }
        secondary={
          <ListItemTextChild
            sx={{
              overflow: 'hidden',
              display: 'flex',
              alignItems: 'center',
              pt: '2px',
            }}
          >
            <Box sx={{ marginTop: '2px' }}>
              <StyledTypeBox>{group.type}</StyledTypeBox>
            </Box>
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
