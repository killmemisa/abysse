import { alpha, Box, styled } from '@mui/material'

export const ProfileBox = styled(Box)(({ theme, 'aria-pressed': selected }) => {
  const { background, primary, text } = theme.palette

  return {
    position: 'relative',
    display: 'block',
    cursor: 'pointer',
    textAlign: 'left',
    width: '100%',
    height: '100%',
    padding: '18px',
    boxSizing: 'border-box',
    backgroundColor: selected ? alpha(primary.main, 0.06) : background.paper,
    border: `1px solid ${alpha(primary.main, selected ? 0.28 : 0.1)}`,
    borderRadius: '8px',
    boxShadow: selected
      ? `inset 0 0 0 1px ${alpha(primary.main, 0.08)}`
      : 'none',
    color: text.secondary,
    transition: 'border-color 160ms ease, background-color 160ms ease',
    '&:hover': { borderColor: alpha(primary.main, 0.5) },
    '&:focus-visible': {
      outline: `1px solid ${primary.main}`,
      outlineOffset: -1,
    },
    '& h2': { color: text.primary, fontSize: 14, fontWeight: 550 },
  }
})
