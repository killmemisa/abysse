import { Fade, type FadeProps } from '@mui/material'
import { alpha, createTheme, keyframes, type Theme } from '@mui/material/styles'
import { createSvgIcon } from '@mui/material/utils'
import { createElement } from 'react'

import { listRoom } from '@/components/orbita/orbita-select'

// The Orbita tokens (orbita.css). MUI renders menus, tooltips and dialogs in
// portals outside .orbita, so their surfaces carry the tokens themselves.
const ink = 'var(--mui-ink, #f3eefa)'
const ink2 = 'var(--mui-ink-2, #b0a8c0)'
const ink3 = 'var(--mui-ink-3, #8a83a0)'
// --ink-btn: halfway from ink2 to ink, the label of every unfilled button.
const inkBtn = 'var(--mui-ink-btn, #d2cbdd)'
const line = 'var(--mui-line, rgba(236, 226, 255, 0.075))'
const line2 = 'var(--mui-line-2, rgba(236, 226, 255, 0.13))'
const surface = 'var(--mui-surface, rgba(255, 255, 255, 0.028))'
const surface2 = 'var(--mui-surface-2, rgba(255, 255, 255, 0.05))'
const bad = 'var(--mui-bad, #ff8597)'
const badSoft = 'var(--mui-bad-a, rgba(255, 133, 151, 0.14))'
const accentA = (a: number) =>
  `hsl(var(--theme-hue, 300) var(--theme-sat, 100%) var(--theme-light, 82%) / ${a})`
const accent =
  'hsl(var(--theme-hue, 300) var(--theme-sat, 100%) var(--theme-light, 82%))'
const accentHi =
  'var(--mui-accent-hi, hsl(var(--theme-hue, 300) 100% calc(var(--theme-light, 82%) + 13%)))'
const accentInk = 'var(--mui-accent-ink, hsl(var(--theme-hue, 300) 40% 12%))'

const tokens = {
  '--hue': 'var(--theme-hue, 300)',
  '--sat': 'var(--theme-sat, 100%)',
  '--light': 'var(--theme-light, 82%)',
  '--accent': 'hsl(var(--hue) var(--sat) var(--light))',
  '--accent-hi':
    'var(--mui-accent-hi, hsl(var(--hue) 100% calc(var(--light) + 13%)))',
  '--accent-ink': 'var(--mui-accent-ink, hsl(var(--hue) 40% 12%))',
  '--a08': 'hsl(var(--hue) var(--sat) var(--light) / 0.08)',
  '--a12': 'hsl(var(--hue) var(--sat) var(--light) / 0.12)',
  '--a18': 'hsl(var(--hue) var(--sat) var(--light) / 0.18)',
  '--a26': 'hsl(var(--hue) var(--sat) var(--light) / 0.26)',
  '--a40': 'hsl(var(--hue) var(--sat) var(--light) / 0.4)',
  '--a60': 'hsl(var(--hue) var(--sat) var(--light) / 0.6)',
  '--ink': ink,
  '--ink-2': ink2,
  '--ink-3': ink3,
  '--ink-4': 'var(--mui-ink-4, #4f4960)',
  '--ink-btn': inkBtn,
  '--ok': 'var(--mui-ok, #7fe3b6)',
  '--warn': 'var(--mui-warn, #f5c57e)',
  '--bad': bad,
  '--bad-a': badSoft,
  '--line': line,
  '--line-2': line2,
  '--surface': surface,
  '--surface-2': surface2,
  '--spec': '1',
  // The studio sheets draw their rules with these.
  '--border': line,
  '--divider-color': line,
}

// The glass rim of every Orbita panel: bright top-left, accent bottom-right.
const rim = {
  content: '""',
  position: 'absolute',
  inset: 0,
  padding: 1,
  borderRadius: 'inherit',
  pointerEvents: 'none',
  background: `linear-gradient(150deg, rgba(255, 255, 255, 0.32) 0%, rgba(255, 255, 255, 0.07) 20%, rgba(255, 255, 255, 0.025) 45%, rgba(255, 255, 255, 0.02) 62%, ${accentA(0.28)} 90%, rgba(255, 255, 255, 0.12) 100%)`,
  WebkitMask:
    'linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0)',
  WebkitMaskComposite: 'xor',
  maskComposite: 'exclude',
}

// The popovers' dense glass (.orbita-pop, the mockup's .rt-menu).
const popGlass = {
  ...tokens,
  padding: 6,
  border: 0,
  borderRadius: 16,
  color: ink,
  background:
    'var(--mui-pop, linear-gradient(180deg, rgba(31, 26, 46, 0.93), rgba(15, 12, 23, 0.95)))',
  WebkitBackdropFilter: 'blur(24px) saturate(1.5)',
  backdropFilter: 'blur(24px) saturate(1.5)',
  boxShadow:
    'var(--mui-pop-shadow, inset 0 1px 0 rgba(255, 255, 255, 0.09), 0 30px 70px -30px rgba(0, 0, 0, 0.7))',
  '&::after': rim,
}

const option = {
  minHeight: 0,
  padding: 8,
  gap: 10,
  borderRadius: 10,
  color: ink2,
  fontSize: 13,
  fontWeight: 500,
  lineHeight: 1.3,
  whiteSpace: 'normal',
  transition: 'background 150ms, color 150ms',
}

// The mockup's check mark, drawn by the selected option of a select's list.
const check = {
  content: '""',
  flex: 'none',
  width: 16,
  height: 16,
  marginLeft: 'auto',
  background: accentHi,
  mask: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='1.6' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m5.5 12.5 4 4 9-9'/%3E%3C/svg%3E") center / 16px no-repeat`,
}

const ring = { outline: `2px solid ${accent}`, outlineOffset: 2 }

const ChevronDown = createSvgIcon(
  createElement('path', {
    d: 'm6 9.5 6 6 6-6',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.6,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
  }),
  'ChevronDown',
)

const sheetIn = keyframes`
  from {
    opacity: 0;
  }
`

// MuiPopover's marginThreshold: how close to the window's edges it may come.
const POPOVER_MARGIN = 12

// A select's list follows OrbitaSelect's rule (listRoom): it opens below its
// field and, when the room there is short, shrinks and scrolls rather than
// being pushed up over the field; only with really no room below does it open
// above. Popover positions the paper after this, by its new height.
function fitSelectMenu(paper: HTMLElement) {
  const list = paper.querySelector('[role="listbox"]')
  const anchor = list?.id
    ? document.querySelector(`[aria-controls="${CSS.escape(list.id)}"]`)
        ?.parentElement
    : null
  if (!anchor) return
  const rect = anchor.getBoundingClientRect()
  const { side, room } = listRoom(rect, paper.offsetHeight)
  paper.style.maxHeight = `${room}px`
  if (side === 'bottom') return
  // Popover lifts a list that overflows the window to its bottom edge; the
  // margin takes it from there to just above the field.
  const height = paper.offsetHeight
  const top = Math.min(
    rect.bottom,
    window.innerHeight - POPOVER_MARGIN - height,
  )
  paper.style.marginTop = `${rect.top - 6 - height - top}px`
}

// MUI fades the dialog's container, an ancestor of the glass sheet: while an
// ancestor's opacity is below 1 the sheet's backdrop blur is cut off from the
// app, so the glass would appear only once the fade ended. The container
// stays opaque; the sheet fades itself (MuiDialog styles below).
function SheetTransition({ style, onEnter, onExit, ...props }: FadeProps) {
  return createElement(Fade, {
    ...props,
    style: { ...style, opacity: 1 },
    onEnter: (node: HTMLElement, appearing: boolean) => {
      delete node.dataset.leaving
      onEnter?.(node, appearing)
    },
    onExit: (node: HTMLElement) => {
      node.dataset.leaving = ''
      onExit?.(node)
    },
  })
}

export function withAbysseComponents(base: Theme): Theme {
  const dark = base.palette.mode === 'dark'
  const accentMain = base.palette.primary.main
  const surfaceSolid = dark
    ? 'var(--mui-solid, #19171f)'
    : 'var(--mui-solid, #ffffff)'
  const raised = dark
    ? 'var(--mui-raised, #211d28)'
    : 'var(--mui-raised, #faf7ff)'
  const edge = dark ? 'var(--mui-edge, #2c2b32)' : 'var(--mui-edge, #76529829)'
  const muted = dark ? ink3 : 'var(--mui-ink-3, #6e627b)'
  return createTheme(base, {
    shape: { borderRadius: 8 },
    typography: {
      fontSize: 13,
      h5: { fontSize: 30, fontWeight: 630, letterSpacing: 0 },
      h6: { fontSize: 16, fontWeight: 600, letterSpacing: 0 },
      subtitle1: { fontSize: 14, fontWeight: 600 },
      subtitle2: { fontSize: 13, fontWeight: 600 },
      body1: { fontSize: 13, lineHeight: 1.55 },
      body2: { fontSize: 12, lineHeight: 1.5 },
      caption: { fontSize: 11, color: muted },
      button: {
        fontSize: 13,
        fontWeight: 560,
        lineHeight: 1.5,
        textTransform: 'none',
      },
    },
    palette: {
      divider: edge,
      action: {
        hover: alpha(accentMain, 0.055),
        selected: alpha(accentMain, 0.11),
      },
    },
    components: {
      MuiButtonBase: {
        defaultProps: { disableRipple: true },
        styleOverrides: { root: { '&.Mui-focusVisible': ring } },
      },
      // The mockup's .btn: primary for contained, ghost for outlined and text.
      MuiButton: {
        defaultProps: { disableElevation: true, size: 'small' },
        styleOverrides: {
          root: {
            minWidth: 0,
            minHeight: 34,
            padding: '7px 14px',
            gap: 8,
            borderRadius: 10,
            fontSize: 13,
            fontWeight: 560,
            lineHeight: '20px',
            letterSpacing: 0,
            textTransform: 'none',
            whiteSpace: 'nowrap',
            transition:
              'background 180ms, color 180ms, box-shadow 250ms, transform 120ms',
            '&:active:not(.Mui-disabled)': { transform: 'scale(0.97)' },
            '&.Mui-focusVisible': ring,
            '& .MuiButton-startIcon, & .MuiButton-endIcon': { margin: 0 },
            '& .MuiButton-startIcon > :nth-of-type(1), & .MuiButton-endIcon > :nth-of-type(1)':
              { fontSize: 16 },
          },
          contained: {
            background: accent,
            color: accentInk,
            boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.35)',
            '&:hover': {
              background: accentHi,
              boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.35)',
            },
            // Unfilled, so a primary action with nothing to do does not read as ready.
            '&.Mui-disabled': {
              background: surface,
              color: ink3,
              boxShadow: `inset 0 0 0 1px ${line}`,
            },
            '&.MuiButton-colorError, &.MuiButton-colorError:hover': {
              background: badSoft,
              color: bad,
              boxShadow: 'none',
            },
          },
          outlined: {
            border: 0,
            color: inkBtn,
            background: surface,
            boxShadow: `inset 0 0 0 1px ${line}`,
            '&:hover': {
              border: 0,
              color: ink,
              background: surface2,
              boxShadow: `inset 0 0 0 1px ${line2}`,
            },
            '&.Mui-disabled': {
              border: 0,
              color: ink3,
              opacity: 0.6,
            },
            '&.MuiButton-colorError': { color: bad },
          },
          // A bare label next to framed buttons read as a caption, not as an action.
          text: {
            color: inkBtn,
            background: surface,
            boxShadow: `inset 0 0 0 1px ${line}`,
            '&:hover': {
              color: ink,
              background: surface2,
              boxShadow: `inset 0 0 0 1px ${line2}`,
            },
            '&.Mui-disabled': { color: ink3, opacity: 0.6 },
            '&.MuiButton-colorError': { color: bad },
          },
        },
      },
      // The mockup's .icon-btn.
      MuiIconButton: {
        defaultProps: { size: 'small' },
        styleOverrides: {
          root: {
            width: 32,
            height: 32,
            padding: 7,
            border: 0,
            borderRadius: 9,
            background: 'transparent',
            color: inkBtn,
            transition: 'background 150ms, color 150ms',
            '&:hover': {
              background: 'var(--mui-hover, rgba(255, 255, 255, 0.06))',
              color: ink,
            },
            // An (i) that only explains stays quieter than the actions beside it.
            '&.tip-hint': { color: ink3 },
            '&.Mui-focusVisible': ring,
            '&.Mui-disabled': { color: ink3, opacity: 0.45 },
            '&.MuiIconButton-colorError': { color: bad },
            '&.MuiIconButton-colorError:hover': { background: badSoft },
          },
        },
      },
      MuiSvgIcon: {
        styleOverrides: {
          root: { fontSize: 18 },
          fontSizeSmall: { fontSize: 18 },
        },
      },
      MuiPaper: {
        styleOverrides: {
          root: { backgroundImage: 'none' },
          rounded: { borderRadius: 7 },
        },
      },
      MuiDialog: {
        defaultProps: {
          maxWidth: 'sm',
          slots: { transition: SheetTransition },
        },
        styleOverrides: {
          container: {
            '&[data-leaving] > .MuiDialog-paper': {
              opacity: 0,
              transition: 'opacity 150ms ease-in',
            },
          },
          // The mockup's .sheet. Doubled to outrank .MuiPaper-rounded and the
          // studio sheets' own radius.
          paper: {
            '&&': {
              ...tokens,
              border: 0,
              borderRadius: 18,
              color: ink,
              background:
                'var(--mui-sheet, linear-gradient(180deg, rgba(31, 26, 46, 0.94), rgba(15, 12, 23, 0.96)))',
              WebkitBackdropFilter: 'blur(24px) saturate(1.5)',
              backdropFilter: 'blur(24px) saturate(1.5)',
              boxShadow:
                'var(--mui-sheet-shadow, inset 0 1px 0 rgba(255, 255, 255, 0.09), 0 40px 100px -20px rgba(0, 0, 0, 0.9))',
              overflow: 'hidden',
              animation: `${sheetIn} 220ms cubic-bezier(0.16, 1, 0.3, 1)`,
            },
            '&::after': rim,
          },
        },
      },
      MuiDialogTitle: {
        styleOverrides: {
          root: {
            padding: '18px 20px 10px',
            border: 0,
            color: ink,
            fontSize: 16,
            fontWeight: 640,
            lineHeight: 1.35,
            letterSpacing: 0,
            '& .MuiTypography-h6': {
              fontSize: 16,
              fontWeight: 640,
              lineHeight: 1.35,
              letterSpacing: 0,
            },
          },
        },
      },
      MuiDialogContent: {
        styleOverrides: {
          root: {
            padding: '4px 20px 8px',
            fontSize: 13,
            '.MuiDialogTitle-root + &': { paddingTop: 4 },
          },
          dividers: { borderColor: line },
        },
      },
      MuiDialogContentText: {
        styleOverrides: { root: { color: ink3, fontSize: 12.5 } },
      },
      MuiDialogActions: {
        styleOverrides: {
          root: {
            gap: 8,
            padding: '12px 20px 18px',
            borderTop: `1px solid ${line}`,
            '& > :not(style) ~ :not(style)': { marginLeft: 0 },
          },
        },
      },
      MuiBackdrop: {
        styleOverrides: {
          root: {
            backgroundColor: 'var(--mui-backdrop, rgba(4, 3, 8, 0.6))',
            WebkitBackdropFilter: 'blur(4px)',
            backdropFilter: 'blur(4px)',
            '&.MuiBackdrop-invisible': {
              backgroundColor: 'transparent',
              WebkitBackdropFilter: 'none',
              backdropFilter: 'none',
            },
          },
        },
      },
      // Reveals are opacity only, on the glass itself; a CSS animation on top
      // of MUI's own transition made the menus hitch.
      MuiPopover: {
        defaultProps: {
          slots: { transition: Fade },
          transitionDuration: 140,
          marginThreshold: POPOVER_MARGIN,
        },
        styleOverrides: {
          paper: {
            '&&': { ...popGlass, overflow: 'hidden' },
            boxSizing: 'border-box',
            display: 'flex',
            flexDirection: 'column',
            '& > *': { minHeight: 0, overflowY: 'auto' },
            '& .MuiListSubheader-root': {
              position: 'static',
              padding: '8px 8px 4px',
              background: 'none',
              color: ink3,
              fontSize: 11.5,
              fontWeight: 600,
              lineHeight: 1.3,
            },
            '& .MuiDivider-root': {
              margin: '5px 6px',
              borderColor: line,
            },
          },
        },
      },
      MuiMenu: {
        defaultProps: { slots: { transition: Fade }, transitionDuration: 140 },
        styleOverrides: {
          // A select's list keeps the mockup's 6 px from its field.
          paper: { '&:has(> [role="listbox"])': { marginTop: 6 } },
          list: { padding: 0, outline: 0 },
        },
      },
      MuiMenuItem: {
        styleOverrides: {
          root: {
            ...option,
            '&:hover, &.Mui-focusVisible': {
              color: ink,
              background: 'var(--mui-hover-2, rgba(255, 255, 255, 0.055))',
            },
            '&.Mui-focusVisible': { outline: 'none' },
            '&.Mui-selected': { color: ink, background: accentA(0.12) },
            '&.Mui-selected:hover, &.Mui-selected.Mui-focusVisible': {
              background: accentA(0.17),
            },
            '[role="listbox"] > &.Mui-selected::after': check,
            '&.Mui-disabled': { opacity: 0.45 },
            '& .MuiListItemIcon-root': {
              minWidth: 22,
              color: 'inherit',
            },
          },
        },
      },
      MuiAutocomplete: {
        styleOverrides: {
          paper: {
            '&&': { ...popGlass, overflow: 'hidden' },
            position: 'relative',
            marginTop: 6,
          },
          listbox: {
            padding: 0,
            '& .MuiAutocomplete-option': {
              ...option,
              '&.Mui-focused': {
                color: ink,
                background: 'var(--mui-hover-2, rgba(255, 255, 255, 0.055))',
              },
              '&[aria-selected="true"], &[aria-selected="true"].Mui-focused': {
                color: ink,
                background: accentA(0.12),
              },
            },
          },
          groupLabel: {
            padding: '8px 8px 4px',
            background: 'none',
            color: ink3,
            fontSize: 11.5,
            fontWeight: 600,
            lineHeight: 1.3,
          },
          noOptions: { padding: '12px 8px', color: ink3, fontSize: 12.5 },
          loading: { padding: '12px 8px', color: ink3, fontSize: 12.5 },
          popupIndicator: { width: 26, height: 26, padding: 4, color: ink3 },
          clearIndicator: { width: 26, height: 26, padding: 4, color: ink3 },
        },
      },
      // Like the mockup's toasts: a small dense chip with a hairline.
      MuiTooltip: {
        defaultProps: { slots: { transition: Fade } },
        styleOverrides: {
          tooltip: {
            maxWidth: 300,
            padding: '7px 10px',
            borderRadius: 10,
            background:
              'var(--mui-tip, linear-gradient(180deg, rgba(38, 32, 56, 0.94), rgba(20, 16, 30, 0.96)))',
            WebkitBackdropFilter: 'blur(18px)',
            backdropFilter: 'blur(18px)',
            boxShadow: `inset 0 0 0 1px ${line2}, 0 16px 40px -14px rgba(0, 0, 0, 0.8)`,
            color: ink2,
            fontSize: 12,
            fontWeight: 450,
            lineHeight: 1.45,
          },
          arrow: { color: 'var(--mui-tip-arrow, rgb(34, 29, 50))' },
        },
      },
      MuiTextField: { defaultProps: { size: 'small', variant: 'outlined' } },
      MuiInputBase: {
        styleOverrides: {
          root: { color: ink, fontSize: 13 },
          input: { '&::placeholder': { color: ink3, opacity: 1 } },
        },
      },
      // The mockup's .field: a dark well whose edge lights up on focus.
      MuiOutlinedInput: {
        styleOverrides: {
          root: {
            borderRadius: 9,
            background: 'var(--mui-field, rgba(0, 0, 0, 0.25))',
            transition: 'background 200ms, box-shadow 200ms',
            '& .MuiOutlinedInput-notchedOutline': {
              borderWidth: 1,
              borderColor: line,
              transition: 'border-color 200ms',
            },
            '&:hover .MuiOutlinedInput-notchedOutline': { borderColor: line2 },
            '&.Mui-focused': {
              background: 'var(--mui-field-hover, rgba(0, 0, 0, 0.3))',
              boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.06)',
            },
            '&.Mui-focused .MuiOutlinedInput-notchedOutline': {
              borderWidth: 1,
              borderColor: accentA(0.6),
            },
            '&.Mui-error .MuiOutlinedInput-notchedOutline': {
              borderColor: bad,
            },
            '&.Mui-disabled': { opacity: 0.45 },
            '&.Mui-disabled .MuiOutlinedInput-notchedOutline': {
              borderColor: line,
            },
          },
          input: {
            '&:not(textarea)': {
              height: 20,
              paddingTop: 7,
              paddingBottom: 7,
              lineHeight: '20px',
            },
          },
          multiline: { padding: '7px 14px' },
          notchedOutline: { borderColor: line },
        },
      },
      MuiInputLabel: {
        styleOverrides: {
          root: {
            color: ink3,
            fontSize: 12.5,
            '&.Mui-focused': { color: ink2 },
          },
        },
      },
      MuiFormHelperText: {
        styleOverrides: {
          root: { color: ink3, fontSize: 11.5, marginLeft: 2 },
        },
      },
      // The mockup's .select: a light surface with a chevron; its edge lights
      // up on keyboard focus, as the mockup's select does.
      MuiSelect: {
        defaultProps: {
          size: 'small',
          IconComponent: ChevronDown,
          MenuProps: {
            anchorOrigin: { vertical: 'bottom', horizontal: 'left' },
            transformOrigin: { vertical: 'top', horizontal: 'left' },
            slotProps: { transition: { onEnter: fitSelectMenu } },
          },
        },
        styleOverrides: {
          root: {
            '&&': { background: surface },
            '&&:hover': { background: surface2 },
            '&&.Mui-focused': { background: surface, boxShadow: 'none' },
            '&&.Mui-focused .MuiOutlinedInput-notchedOutline': {
              borderColor: line,
            },
            '&&:has(.MuiSelect-select:focus-visible) .MuiOutlinedInput-notchedOutline':
              { borderColor: accentA(0.6) },
          },
          select: {
            '&&': {
              minHeight: 18,
              height: 'auto',
              padding: '7px 32px 7px 12px',
              fontSize: 12.5,
              lineHeight: '18px',
              borderRadius: 'inherit',
            },
            '&:focus-visible': {
              outline: 'none',
              boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.06)',
            },
          },
          icon: {
            top: 'calc(50% - 8px)',
            right: 9,
            fontSize: 16,
            color: ink3,
            transition: 'transform 300ms cubic-bezier(0.16, 1, 0.3, 1)',
          },
          iconOpen: { transform: 'rotate(180deg)' },
        },
      },
      // The mockup's .switch, so MUI rows match the Orbita switches beside them.
      MuiSwitch: {
        styleOverrides: {
          root: {
            width: 38,
            height: 22,
            padding: 0,
            flexShrink: 0,
            overflow: 'visible',
            margin: '2px 0',
          },
          switchBase: {
            padding: 3,
            color: 'var(--mui-thumb, #cbc3d8)',
            transition: 'transform 180ms cubic-bezier(0.16, 1, 0.3, 1)',
            '&:hover': { background: 'transparent' },
            // MUI's input spans three thumbs and the root doesn't clip it, so it
            // reached over the button left of the switch: it covers the 38px
            // pill from either thumb position.
            '& .MuiSwitch-input': { left: 0, width: 38 },
            '&.Mui-checked': {
              transform: 'translateX(16px)',
              color: 'var(--mui-thumb-on, #ffffff)',
              '& .MuiSwitch-input': { left: -16 },
              '& + .MuiSwitch-track': {
                backgroundColor: accent,
                opacity: 1,
              },
            },
            // Dimmed, in the thumb's own colours rather than MUI's grey.
            '&.Mui-disabled': {
              opacity: 0.6,
              color: 'var(--mui-thumb, #cbc3d8)',
            },
            '&.Mui-disabled.Mui-checked': {
              color: 'var(--mui-thumb-on, #ffffff)',
            },
            '&.Mui-disabled + .MuiSwitch-track': { opacity: 0.45 },
            '&.Mui-focusVisible + .MuiSwitch-track': ring,
          },
          thumb: {
            width: 16,
            height: 16,
            borderRadius: '50%',
            boxShadow: '0 2px 6px rgba(0, 0, 0, 0.4)',
          },
          track: {
            border: 0,
            borderRadius: 20,
            backgroundColor: 'var(--mui-track, rgba(255, 255, 255, 0.09))',
            boxShadow: `inset 0 0 0 1px ${line2}`,
            opacity: 1,
            transition: 'background-color 300ms, box-shadow 300ms',
          },
        },
      },
      MuiCheckbox: {
        defaultProps: { size: 'small' },
        styleOverrides: { root: { color: muted, padding: 6 } },
      },
      MuiRadio: {
        defaultProps: { size: 'small' },
        styleOverrides: { root: { color: muted, padding: 6 } },
      },
      MuiSlider: {
        styleOverrides: {
          thumb: { width: 13, height: 13 },
          rail: { opacity: 0.18 },
          track: { border: 0 },
        },
      },
      MuiTabs: {
        styleOverrides: {
          root: { minHeight: 38 },
          indicator: { height: 2, borderRadius: 2 },
        },
      },
      MuiTab: {
        styleOverrides: {
          root: {
            minHeight: 38,
            padding: '8px 14px',
            fontSize: 13,
            textTransform: 'none',
          },
        },
      },
      // The mockup's .segmented.
      MuiToggleButtonGroup: {
        styleOverrides: {
          root: {
            gap: 2,
            padding: 3,
            border: 0,
            borderRadius: 11,
            background: 'var(--mui-field, rgba(0, 0, 0, 0.22))',
            boxShadow: `inset 0 0 0 1px ${line}`,
          },
          grouped: { margin: 0, border: 0, borderRadius: '8px !important' },
        },
      },
      MuiToggleButton: {
        styleOverrides: {
          root: {
            height: 28,
            padding: '0 12px',
            border: 0,
            borderRadius: 8,
            color: ink3,
            fontSize: 12.5,
            fontWeight: 540,
            lineHeight: 1,
            textTransform: 'none',
            '&:hover': { color: ink2, background: 'transparent' },
            '&.Mui-selected, &.Mui-selected:hover': {
              color: ink,
              background: 'var(--mui-hover-2, rgba(255, 255, 255, 0.07))',
              boxShadow: `inset 0 0 0 1px ${line2}, 0 4px 14px -6px rgba(0, 0, 0, 0.6)`,
            },
          },
        },
      },
      MuiChip: {
        styleOverrides: {
          root: { fontSize: 11, height: 24, borderRadius: 6 },
          outlined: { borderColor: edge },
          label: { padding: '0 8px' },
        },
      },
      MuiLinearProgress: {
        styleOverrides: {
          root: {
            height: 4,
            borderRadius: 7,
            backgroundColor: alpha(accentMain, 0.1),
          },
          bar: { borderRadius: 7 },
        },
      },
      MuiAlert: {
        styleOverrides: {
          root: {
            fontSize: 13,
            fontWeight: 400,
            lineHeight: 1.5,
            borderRadius: 7,
            backgroundImage: 'none',
            backgroundColor: surfaceSolid,
            color: base.palette.text.primary,
            border: `1px solid ${edge}`,
            padding: '8px 12px',
            '&.MuiAlert-colorSuccess': {
              borderColor: dark
                ? 'var(--mui-ok-edge, #355548)'
                : 'var(--mui-ok-edge, #b3dac4)',
              '& .MuiAlert-icon': {
                color: dark
                  ? 'var(--mui-ok-icon, #79dbb0)'
                  : 'var(--mui-ok-icon, #258253)',
              },
            },
            '&.MuiAlert-colorError': {
              borderColor: dark
                ? 'var(--mui-bad-edge, #67404d)'
                : 'var(--mui-bad-edge, #e8bac8)',
              '& .MuiAlert-icon': {
                color: dark
                  ? 'var(--mui-bad-icon, #f28bac)'
                  : 'var(--mui-bad-icon, #ba365d)',
              },
            },
            '&.MuiAlert-colorWarning': {
              borderColor: dark
                ? 'var(--mui-warn-edge, #655439)'
                : 'var(--mui-warn-edge, #e7d0a9)',
              '& .MuiAlert-icon': {
                color: dark
                  ? 'var(--mui-warn-icon, #e8c181)'
                  : 'var(--mui-warn-icon, #956519)',
              },
            },
            '&.MuiAlert-colorInfo': {
              borderColor: alpha(accentMain, 0.3),
              '& .MuiAlert-icon': { color: accentMain },
            },
          },
          icon: { fontSize: 19, opacity: 1, padding: '6px 0', marginRight: 10 },
          message: { padding: '6px 0', overflowWrap: 'anywhere' },
        },
      },
      MuiAccordion: {
        styleOverrides: {
          root: {
            background: surfaceSolid,
            border: `1px solid ${edge}`,
            boxShadow: 'none',
            '&::before': { display: 'none' },
          },
        },
      },
      MuiTableCell: {
        styleOverrides: {
          root: { fontSize: 12, borderColor: edge, padding: '11px 14px' },
          head: {
            color: muted,
            fontSize: 11,
            fontWeight: 600,
            background: raised,
          },
        },
      },
    },
  })
}
