export const settingDialogContentSx = {
  width: 520,
  '& .MuiListItem-root': {
    gap: 1.5,
    minHeight: 48,
    flexWrap: 'wrap',
  },
  '& .MuiListItemText-root': {
    minWidth: 0,
    flex: '1 1 160px',
  },
  '& .MuiListItemText-primary': { fontSize: 13, lineHeight: 1.5 },
  '& .MuiListItemText-secondary': { fontSize: 12, lineHeight: 1.5, mt: 0.5 },
  '& .MuiListItem-root > .MuiInputBase-root, & .MuiListItem-root > .MuiFormControl-root':
    {
      flexShrink: 0,
      maxWidth: '100%',
    },
  '& .MuiListItem-root > .MuiSwitch-root': { flexShrink: 0, mr: 0 },
} as const
