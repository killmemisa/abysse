import { Divider, Fade, ListSubheader, Menu, MenuItem } from '@mui/material'
import { useState } from 'react'

import { OrbitaIcon, type OrbitaIconName } from './orbita-icon'

export interface OrbitaMenuItem {
  id: string
  icon: OrbitaIconName
  label: string
  note?: string
  title?: string
  danger?: boolean
  disabled?: boolean
  run: () => void
}

/** Falsy entries are skipped, `'-'` separates groups. */
export type OrbitaMenuEntry = OrbitaMenuItem | '-' | false | null | undefined

export interface OrbitaMenuAnchor {
  element: HTMLElement
  position?: { left: number; top: number }
}

interface Props {
  anchor: OrbitaMenuAnchor | null
  label: string
  title?: string
  /** Built only while the menu is shown. */
  entries: () => OrbitaMenuEntry[]
  onClose: () => void
}

// A closed menu renders nothing: every card holds one, and a closed MUI menu
// still ran its popover and modal on each render of the page.
export function OrbitaMenu({ anchor, ...menu }: Props) {
  const [shown, setShown] = useState(!!anchor)
  if (anchor && !shown) setShown(true)
  if (!shown && !anchor) return null
  return (
    <OrbitaMenuPopup
      {...menu}
      anchor={anchor}
      onExited={() => setShown(false)}
    />
  )
}

function OrbitaMenuPopup({
  anchor,
  label,
  title,
  entries,
  onClose,
  onExited,
}: Props & { onExited: () => void }) {
  const items = entries().filter(Boolean) as (OrbitaMenuItem | '-')[]
  const visible = items.filter(
    (entry, index) =>
      entry !== '-' ||
      (index > 0 && index < items.length - 1 && items[index - 1] !== '-'),
  )
  return (
    <Menu
      open={!!anchor}
      anchorEl={anchor?.element}
      anchorReference={anchor?.position ? 'anchorPosition' : 'anchorEl'}
      anchorPosition={anchor?.position}
      anchorOrigin={{ horizontal: 'right', vertical: 'bottom' }}
      transformOrigin={{ horizontal: 'right', vertical: 'top' }}
      marginThreshold={12}
      onClose={onClose}
      slots={{ transition: Fade }}
      slotProps={{
        paper: { className: 'orbita-pop' },
        list: { 'aria-label': label, dense: true },
        transition: { timeout: 140, onExited },
      }}
    >
      {title && (
        <ListSubheader className="orbita-pop-head" disableSticky>
          {title}
        </ListSubheader>
      )}
      {visible.map((entry, index) =>
        entry === '-' ? (
          <Divider
            key={`after-${(visible[index - 1] as OrbitaMenuItem).id}`}
            className="orbita-pop-sep"
          />
        ) : (
          <MenuItem
            key={entry.id}
            data-action={entry.id}
            className={entry.danger ? 'is-danger' : undefined}
            disabled={entry.disabled}
            title={entry.title}
            onClick={() => {
              onClose()
              entry.run()
            }}
          >
            <span className="orbita-pop-ic">
              <OrbitaIcon name={entry.icon} />
            </span>
            <span className="orbita-pop-copy">
              <strong>{entry.label}</strong>
              {entry.note && <small>{entry.note}</small>}
            </span>
          </MenuItem>
        ),
      )}
    </Menu>
  )
}
