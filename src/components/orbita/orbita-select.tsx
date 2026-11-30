import {
  Fragment,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { useTranslation } from 'react-i18next'

import { OrbitaIcon } from '@/components/profile/orbita-icon'

import './orbita-select.css'

export interface OrbitaSelectOption<T extends string = string> {
  value: T
  label: string
  note?: string
  icon?: ReactNode
  /** Consecutive options with the same group share a heading. */
  group?: string
  disabled?: boolean
  /** Listed whatever the search, such as an "automatic" choice above a long list. */
  pinned?: boolean
}

interface OrbitaSelectProps<T extends string> {
  value: T
  options: readonly OrbitaSelectOption<T>[]
  onChange: (value: T) => void
  /** Accessible name of the field and of its list. */
  label: string
  id?: string
  className?: string
  /** With `children` the trigger drops the field look and carries only this class. */
  triggerClassName?: string
  children?: ReactNode
  disabled?: boolean
  title?: string
  hint?: string
  placeholder?: string
  /** Shown by default for lists longer than 12. */
  search?: boolean
  searchPlaceholder?: string
  /** Otherwise the list fits its options, never narrower than the trigger. */
  menuWidth?: number
  /** The list is opening: options read from the system can be read again. */
  onOpen?: () => void
}

export interface PopoverPlacement {
  side: 'top' | 'bottom'
  room: number
  natural: number
}

/** A select's list opens below its field whenever this much room is there. */
const ROOM_BELOW = 200

/**
 * The side of its anchor a list of `natural` height opens on, and the height
 * it may take there: below when it fits, or when at least `minBelow` is free
 * there (a longer list then shrinks and scrolls), otherwise on the roomier
 * side; never shorter than minHeight. The top keeps clear of the title bar
 * and the window controls.
 */
// eslint-disable-next-line react-refresh/only-export-components
export function listRoom(
  rect: DOMRect,
  natural: number,
  minHeight = 180,
  cap = Infinity,
  minBelow = ROOM_BELOW,
): Omit<PopoverPlacement, 'natural'> {
  const below = window.innerHeight - rect.bottom - 16
  const above = rect.top - 56
  const side =
    Math.min(natural, cap) <= below || below >= minBelow || below >= above
      ? 'bottom'
      : 'top'
  const room = Math.min(
    cap,
    Math.max(minHeight, side === 'bottom' ? below : above),
  )
  return { side, room }
}

/**
 * The mockup's placePopover for a top-layer popover: below the anchor when it
 * fits or when there is more room below (or, with `minBelow`, whenever that
 * much room is there), otherwise above; near the right edge it opens
 * leftwards. Opened above, it hangs from its bottom edge, so a list that
 * shrinks stays on its anchor.
 */
// eslint-disable-next-line react-refresh/only-export-components
export function placePopover(
  element: HTMLElement,
  anchor: HTMLElement,
  minHeight = 180,
  cap = Infinity,
  minBelow = Infinity,
): PopoverPlacement {
  const rect = anchor.getBoundingClientRect()
  const { innerWidth: width, innerHeight: height } = window
  // 'auto', not '': a popover's own stylesheet pins all four edges to 0.
  Object.assign(element.style, {
    top: 'auto',
    right: 'auto',
    bottom: 'auto',
    maxHeight: '',
  })
  const natural = element.offsetHeight
  const w = element.offsetWidth
  const { side, room } = listRoom(rect, natural, minHeight, cap, minBelow)
  element.style.maxHeight = `${room}px`
  if (side === 'bottom') element.style.top = `${rect.bottom + 6}px`
  else element.style.bottom = `${height - rect.top + 6}px`
  const left = rect.left + w > width - 12 ? rect.right - w : rect.left
  element.style.left = `${Math.max(12, Math.min(left, width - w - 12))}px`
  element.dataset.side = side
  return { side, room, natural }
}

const TYPEAHEAD_MS = 700

// Every word of the query, in any order: «ams 1» finds «NL · Amsterdam 1».
function matches(option: OrbitaSelectOption, words: string[]) {
  const text = `${option.label} ${option.group ?? ''}`.toLocaleLowerCase()
  return words.every((word) => text.includes(word))
}

function printable(event: KeyboardEvent) {
  return (
    event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey
  )
}

/**
 * A listbox select in the Orbita look: the mockup's `.select` field (or any
 * trigger content) and a glass list in the top layer. The list stays in the
 * page's DOM, so it reads the page's colours and is never clipped.
 */
export function OrbitaSelect<T extends string>({
  value,
  options,
  onChange,
  label,
  id,
  className,
  triggerClassName,
  children,
  disabled,
  title,
  hint,
  placeholder,
  search,
  searchPlaceholder,
  menuWidth,
  onOpen,
}: OrbitaSelectProps<T>) {
  const { t } = useTranslation()
  const baseId = useId()
  const listId = `${baseId}list`
  const optionId = (index: number) => `${baseId}o${index}`
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const pressedOpenRef = useRef(false)
  const typedRef = useRef({ text: '', at: -Infinity })
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(-1)

  const searchable = search ?? options.length > 12
  const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean)
  const shown = options.flatMap((option, index) =>
    option.pinned || matches(option, words) ? [{ option, index }] : [],
  )
  const choices = shown.filter(({ option }) => !option.disabled)
  const selected = options.findIndex((option) => option.value === value)
  const current = selected >= 0 ? options[selected] : undefined
  const highlighted = choices.some(({ index }) => index === active)
    ? active
    : -1
  const blocks: {
    group?: string
    items: { option: OrbitaSelectOption<T>; index: number }[]
  }[] = []
  for (const item of shown) {
    const last = blocks.at(-1)
    if (last && last.group === item.option.group) last.items.push(item)
    else blocks.push({ group: item.option.group, items: [item] })
  }

  useEffect(() => {
    const pop = popRef.current
    if (!open || !pop) return
    // Like a native list it closes when the window resizes or the page under
    // it scrolls, instead of floating away from its field.
    const close = (event: Event) => {
      if (event.target instanceof Node && pop.contains(event.target)) return
      if (pop.matches(':popover-open')) pop.hidePopover()
    }
    // The wheel over the list moves only the list, never the page behind it.
    const wheel = (event: WheelEvent) => {
      const list = listRef.current
      const max = list ? list.scrollHeight - list.clientHeight : 0
      if (
        !list ||
        !(event.target instanceof Node) ||
        !list.contains(event.target) ||
        max < 1 ||
        (event.deltaY < 0 && list.scrollTop <= 0) ||
        (event.deltaY > 0 && list.scrollTop >= max - 1)
      )
        event.preventDefault()
    }
    window.addEventListener('resize', close)
    document.addEventListener('scroll', close, true)
    pop.addEventListener('wheel', wheel, { passive: false })
    return () => {
      window.removeEventListener('resize', close)
      document.removeEventListener('scroll', close, true)
      pop.removeEventListener('wheel', wheel)
    }
  }, [open])

  useEffect(() => {
    const pop = popRef.current
    if (disabled && pop?.matches(':popover-open')) pop.hidePopover()
  }, [disabled])

  // Scrolls only the list: scrollIntoView would also move the window itself.
  function reveal(index: number, center = false) {
    const list = listRef.current
    const row = document.getElementById(optionId(index))
    if (!list || !row || !list.contains(row)) return
    const heading = row.previousElementSibling?.classList.contains(
      'orbita-select-group',
    )
      ? row.previousElementSibling
      : row
    const box = list.getBoundingClientRect()
    const rowBox = row.getBoundingClientRect()
    const top = heading.getBoundingClientRect().top - box.top + list.scrollTop
    const bottom = rowBox.bottom - box.top + list.scrollTop
    if (center) list.scrollTop = (top + bottom) / 2 - list.clientHeight / 2
    else if (top < list.scrollTop) list.scrollTop = top
    else if (bottom > list.scrollTop + list.clientHeight)
      list.scrollTop = bottom - list.clientHeight
  }

  function show(start?: 'first' | 'last' | number) {
    const pop = popRef.current
    const trigger = triggerRef.current
    if (!pop || !trigger || disabled || pop.matches(':popover-open')) return
    onOpen?.()
    const first = choices[0]?.index ?? -1
    const next =
      start === 'first'
        ? first
        : start === 'last'
          ? (choices.at(-1)?.index ?? -1)
          : typeof start === 'number'
            ? start
            : current && !current.disabled
              ? selected
              : first
    setActive(next)
    setOpen(true)
    Object.assign(pop.style, {
      height: '',
      width: menuWidth ? `${menuWidth}px` : '',
      minWidth: `${trigger.offsetWidth}px`,
    })
    pop.showPopover()
    // Downwards unless the room below is really short: a long list shrinks
    // and scrolls there instead of jumping above its field.
    placePopover(pop, trigger, 180, 420, ROOM_BELOW)
    // Filtering keeps the list's size, so nothing under the pointer moves.
    if (searchable) pop.style.height = `${pop.offsetHeight}px`
    reveal(next >= 0 ? next : selected, true)
    if (searchable) searchRef.current?.focus({ preventScroll: true })
  }

  function hide(refocus: boolean) {
    const pop = popRef.current
    if (pop?.matches(':popover-open')) pop.hidePopover()
    // The toggle event comes a task later; the field reports it at once.
    setOpen(false)
    setQuery('')
    if (refocus) triggerRef.current?.focus({ preventScroll: true })
  }

  function choose(index: number) {
    const option = options[index]
    if (!option || option.disabled) return
    hide(true)
    if (option.value === value) return
    onChange(option.value)
    // A field the change re-mounts gets the focus back by its id.
    if (id)
      requestAnimationFrame(() => {
        if (!document.activeElement || document.activeElement === document.body)
          document.getElementById(id)?.focus({ preventScroll: true })
      })
  }

  function move(step: number | 'first' | 'last') {
    if (!choices.length) return
    const at = choices.findIndex(({ index }) => index === highlighted)
    const next =
      step === 'first'
        ? 0
        : step === 'last'
          ? choices.length - 1
          : at < 0
            ? step > 0
              ? 0
              : choices.length - 1
            : Math.max(0, Math.min(choices.length - 1, at + step))
    setActive(choices[next].index)
    reveal(choices[next].index)
  }

  // Typing the start of a label moves to it; one letter repeated cycles
  // through the labels that start with it.
  function typeahead(key: string, at: number, from: number) {
    const state = typedRef.current
    state.text = at - state.at > TYPEAHEAD_MS ? key : state.text + key
    state.at = at
    const text = state.text.toLocaleLowerCase()
    const repeat = [...text].every((char) => char === text[0])
    const term = repeat ? text[0] : text
    const start = choices.findIndex(({ index }) => index === from)
    const offset = repeat || start < 0 ? 1 : 0
    for (let k = 0; k < choices.length; k++) {
      const item =
        choices[(start + offset + k + choices.length) % choices.length]
      if (item.option.label.toLocaleLowerCase().startsWith(term))
        return item.index
    }
    return -1
  }

  function keyboard(event: KeyboardEvent<HTMLElement>) {
    const isOpen = !!popRef.current?.matches(':popover-open')
    const inSearch = event.target === searchRef.current
    const { key } = event
    const typing =
      event.timeStamp - typedRef.current.at < TYPEAHEAD_MS &&
      !!typedRef.current.text
    if (!isOpen) {
      if (inSearch || event.target !== triggerRef.current) return
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(key)) {
        event.preventDefault()
        show()
      } else if (key === 'Home' || key === 'End') {
        event.preventDefault()
        show(key === 'Home' ? 'first' : 'last')
      } else if (printable(event)) {
        event.preventDefault()
        const found = typeahead(key, event.timeStamp, selected)
        show(found >= 0 ? found : undefined)
      }
      return
    }
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      event.preventDefault()
      if (event.altKey && key === 'ArrowUp' && highlighted >= 0)
        choose(highlighted)
      else move(key === 'ArrowDown' ? 1 : -1)
    } else if (key === 'PageDown' || key === 'PageUp') {
      event.preventDefault()
      move(key === 'PageDown' ? 10 : -10)
    } else if ((key === 'Home' || key === 'End') && !event.shiftKey) {
      event.preventDefault()
      move(key === 'Home' ? 'first' : 'last')
    } else if (key === 'Enter' || (key === ' ' && !inSearch && !typing)) {
      event.preventDefault()
      if (highlighted >= 0) choose(highlighted)
    } else if (key === 'Escape') {
      // Also keeps a surrounding dialog open.
      event.preventDefault()
      event.stopPropagation()
      hide(true)
    } else if (key === 'Tab') {
      hide(false)
    } else if (!inSearch && printable(event)) {
      event.preventDefault()
      const found = typeahead(key, event.timeStamp, highlighted)
      if (found >= 0) {
        setActive(found)
        reveal(found)
      }
    }
  }

  return (
    <span
      className={className ? `orbita-select ${className}` : 'orbita-select'}
      onKeyDown={keyboard}
    >
      <button
        ref={triggerRef}
        id={id}
        type="button"
        role="combobox"
        className={
          children
            ? triggerClassName
            : `orbita-select-field ${triggerClassName ?? ''}`.trim()
        }
        value={value}
        disabled={disabled}
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={
          open && !searchable && highlighted >= 0
            ? optionId(highlighted)
            : undefined
        }
        onPointerDown={() => {
          pressedOpenRef.current = !!popRef.current?.matches(':popover-open')
        }}
        onClick={() => {
          // A press on the open field already closed the list (light dismiss).
          const wasOpen = pressedOpenRef.current
          pressedOpenRef.current = false
          if (wasOpen) return
          if (popRef.current?.matches(':popover-open')) hide(false)
          else show()
        }}
      >
        {children ?? (
          <>
            <span className="orbita-select-value">
              <span className={current ? undefined : 'is-placeholder'}>
                {current?.label ?? placeholder}
              </span>
              {/* Every label, unseen: the field is as wide as its widest
                  option, like a native select, and keeps its size. */}
              {options.map((option) => (
                <span key={option.value} aria-hidden="true">
                  {option.label}
                </span>
              ))}
            </span>
            <OrbitaIcon name="chevron-down" />
          </>
        )}
      </button>
      <div
        ref={popRef}
        popover="auto"
        className="orbita-select-pop"
        onToggle={(event) => {
          if (event.newState === 'open') return
          setOpen(false)
          setQuery('')
        }}
        onMouseDown={(event) => {
          // The focus stays on the field (or in the search box).
          if (event.target !== searchRef.current) event.preventDefault()
        }}
        onClick={(event) => {
          // A surrounding <label> would forward the click to the field.
          if (event.target !== searchRef.current) event.preventDefault()
        }}
      >
        {title && (
          <div className="orbita-select-head">
            <strong>{title}</strong>
            {hint && <small>{hint}</small>}
          </div>
        )}
        {searchable && (
          <label className="orbita-select-search">
            <OrbitaIcon name="search" />
            <input
              ref={searchRef}
              type="search"
              role="combobox"
              value={query}
              placeholder={searchPlaceholder ?? t('shared.select.search')}
              aria-label={searchPlaceholder ?? t('shared.select.search')}
              aria-expanded={open}
              aria-controls={listId}
              aria-autocomplete="list"
              aria-activedescendant={
                open && highlighted >= 0 ? optionId(highlighted) : undefined
              }
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => {
                const text = event.currentTarget.value
                const next = text.toLocaleLowerCase().split(/\s+/)
                setQuery(text)
                setActive(
                  options.findIndex(
                    (option) =>
                      !option.disabled && matches(option, next.filter(Boolean)),
                  ),
                )
                if (listRef.current) listRef.current.scrollTop = 0
              }}
            />
          </label>
        )}
        <div
          ref={listRef}
          id={listId}
          role="listbox"
          aria-label={label}
          className="orbita-select-list"
        >
          {blocks.map(({ group, items }) => {
            const rows = items.map(({ option, index }) => (
              <div
                key={option.value}
                id={optionId(index)}
                role="option"
                aria-selected={index === selected}
                aria-disabled={option.disabled || undefined}
                aria-labelledby={`${optionId(index)}l`}
                aria-describedby={
                  option.note ? `${optionId(index)}n` : undefined
                }
                className={
                  index === highlighted
                    ? 'orbita-select-opt is-active'
                    : 'orbita-select-opt'
                }
                onPointerMove={() => {
                  if (!option.disabled && active !== index) setActive(index)
                }}
                onClick={() => choose(index)}
              >
                {option.icon && (
                  <span className="orbita-select-opt-ic">{option.icon}</span>
                )}
                <span className="orbita-select-opt-copy">
                  <strong id={`${optionId(index)}l`}>{option.label}</strong>
                  {option.note && (
                    <small id={`${optionId(index)}n`}>{option.note}</small>
                  )}
                </span>
                <OrbitaIcon name="check" className="orbita-select-check" />
              </div>
            ))
            const groupId = `${optionId(items[0].index)}g`
            if (!group) return <Fragment key={groupId}>{rows}</Fragment>
            return (
              <div key={groupId} role="group" aria-labelledby={groupId}>
                <div
                  id={groupId}
                  role="presentation"
                  className="orbita-select-group"
                >
                  {group}
                </div>
                {rows}
              </div>
            )
          })}
        </div>
        {!shown.length && (
          <p className="orbita-select-empty" role="status">
            {t('shared.select.noMatches')}
          </p>
        )}
      </div>
    </span>
  )
}
