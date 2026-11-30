import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from 'react'
import { useTranslation } from 'react-i18next'

import { useGlassRefract } from '@/components/abysse/appearance-glass'
import { OrbitaIcon } from '@/components/profile/orbita-icon'
import { useAbyssePing } from '@/hooks/use-abysse-ping'
import { runNodeDeepCheck, type DeepCheck } from '@/services/cmds'
import { classifyDelay, compareByDelay } from '@/utils/delay'

import { nodeLabel, withoutFlag } from '../countries'
import { Flag } from '../flag'

import { edgeGlassTiles, fillGlassFilter } from './glass'
import { GlassMapPieces } from './glass-pieces'
import { Ping } from './home-view'

const PACE = 0.82
const FOLD_MS = 400
const FOLD_EASE = 'cubic-bezier(.16, 1, .3, 1)'

/** Where each group is drawn (the list's content coordinates) and how much of its rows shows. */
type Drawn = Map<Element, { top: number; shown: number }>

interface FoldRun {
  animations: Animation[]
  scrollTop: number
  /** Whether each group was planned folded, to notice a change from elsewhere. */
  folded: Map<Element, boolean>
  timer: number
  end: () => void
}

const foldParts = (section: Element) => {
  const clip = section.querySelector<HTMLElement>('.group-rows')
  const rows = clip?.firstElementChild ?? null
  return { clip, rows }
}

function drawnGroups(groups: Element, list: Element): Drawn {
  const origin = list.getBoundingClientRect().top - list.scrollTop
  return new Map(
    Array.from(groups.children, (section) => {
      const { clip, rows } = foldParts(section)
      const shown =
        clip && rows
          ? clip.getBoundingClientRect().top +
            clip.offsetHeight -
            rows.getBoundingClientRect().top
          : 0
      return [
        section,
        {
          top: section.getBoundingClientRect().top - origin,
          shown: Math.max(0, Math.min(clip?.offsetHeight ?? 0, shown)),
        },
      ]
    }),
  )
}

export interface ServerRow {
  key: string
  name: string
  /** The country the subscription declares for the node, when it does. */
  code: string | null
  /** What the subscription says about the node. */
  description?: string
  delay: number
  updatedAt?: number
  available: boolean
  protocol?: string
}
export interface ServerSection {
  name: string
  current: string
  selected: string
  rows: ServerRow[]
}

interface Props {
  open: boolean
  groups: ServerSection[]
  initialGroup?: string
  pending: boolean
  testing: boolean
  abysse: boolean
  timeout: number
  direct: boolean
  error?: string
  /** The row a click on the globe asked to find. */
  found: string | null
  /** When the list was opened: only results that arrive later announce themselves. */
  openedAt: number
  /** The profile whose nodes the deep check addresses; without one the list offers none. */
  deepCheckProfile?: string
  cardRef: RefObject<HTMLButtonElement | null>
  onClose: () => void
  onSelect: (group: string, row: ServerRow) => void
  onTest: () => void
  /** The country lit on the globe, with the server under the pointer or keys. */
  onHover: (code: string | null, row?: ServerRow) => void
}

const matches = (row: ServerRow, query: string) =>
  row.name.toLocaleLowerCase().includes(query) ||
  (row.description ?? '').toLocaleLowerCase().includes(query) ||
  (row.protocol ?? '').toLocaleLowerCase().includes(query)

export function OrbitaServerPicker({
  open,
  groups,
  initialGroup,
  pending,
  testing,
  abysse,
  timeout,
  direct,
  error,
  found,
  openedAt,
  deepCheckProfile,
  cardRef,
  onClose,
  onSelect,
  onTest,
  onHover,
}: Props) {
  const { t, i18n } = useTranslation()
  const language = i18n.resolvedLanguage || 'en'
  const ping = useAbyssePing()
  const checking = testing || (abysse && ping.running)
  const panelRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const filterRef = useRef<SVGFilterElement>(null)
  const refract = useGlassRefract()
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState(false)
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [focus, setFocus] = useState<string | null>(null)
  const [deep, setDeep] = useState<Record<string, DeepCheck | 'running'>>({})
  const [deepRun, setDeepRun] = useState<{ done: number; total: number } | null>(
    null,
  )
  const aliveRef = useRef(true)
  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
    }
  }, [])
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) {
      setQuery('')
      setFocus(null)
    }
  }
  const needle = query.trim().toLocaleLowerCase()

  // The panel opens out of the server card's own footprint; nothing inside is stretched.
  useEffect(() => {
    const panel = panelRef.current
    if (!panel) return
    const reduced =
      window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
      !!panel.closest('.reduce-motion')
    const cardClip = () => {
      const card = cardRef.current?.getBoundingClientRect()
      const box = panel.getBoundingClientRect()
      return card
        ? `inset(${card.top - box.top}px ${box.right - card.right}px ${box.bottom - card.bottom}px ${card.left - box.left}px round 16px)`
        : 'inset(0px 0px 0px 0px round 20px)'
    }
    const whole = 'inset(0px 0px 0px 0px round 20px)'
    if (open) {
      panel.hidden = false
      const timer = window.setTimeout(
        () => searchRef.current?.focus({ preventScroll: true }),
        80,
      )
      if (!reduced) {
        panel.animate(
          [
            { clipPath: cardClip(), opacity: 0.85 },
            { clipPath: whole, opacity: 1 },
          ],
          { duration: 520 * PACE, easing: 'cubic-bezier(.16, 1, .3, 1)' },
        )
        panel
          .querySelectorAll('.picker-head, .search-wide, .picker-list, .picker-foot')
          .forEach((element, index) =>
            element.animate(
              [
                { opacity: 0, transform: 'translateY(6px)' },
                { opacity: 1, transform: 'none' },
              ],
              {
                duration: 420 * PACE,
                delay: (140 + index * 50) * PACE,
                easing: 'cubic-bezier(.16, 1, .3, 1)',
                fill: 'backwards',
              },
            ),
          )
      }
      return () => window.clearTimeout(timer)
    }
    if (panel.hidden) return
    if (reduced) {
      panel.hidden = true
      return
    }
    const closing = panel.animate(
      [
        { clipPath: whole, opacity: 1 },
        { clipPath: cardClip(), opacity: 0 },
      ],
      { duration: 380 * PACE, easing: 'cubic-bezier(.65, 0, .35, 1)' },
    )
    closing.onfinish = () => {
      panel.hidden = true
    }
    cardRef.current?.focus({ preventScroll: true })
    return () => closing.cancel()
  }, [open, cardRef])

  // Liquid glass: the panel's backdrop is blurred first (CSS), and this filter
  // bends that frost along the rim by the tuner's refraction.
  useEffect(() => {
    const panel = panelRef.current
    const filter = filterRef.current
    if (!panel || !filter) return
    let key = ''
    const apply = () => {
      const w = panel.offsetWidth
      const h = panel.offsetHeight
      if (!w || !h) return
      const radius =
        parseFloat(getComputedStyle(panel).borderTopLeftRadius) || 20
      if (key === `${w}x${h}x${radius}`) return
      key = `${w}x${h}x${radius}`
      const map =
        refract > 0
          ? edgeGlassTiles(w, h, radius, {
              bezel: 26,
              pull: 13,
              maxD: 16,
              mask: true,
              crisp: 0.45,
            })
          : null
      fillGlassFilter(filter, w, h, map, refract)
    }
    const observer = new ResizeObserver(() => requestAnimationFrame(apply))
    observer.observe(panel)
    return () => observer.disconnect()
  }, [refract])

  // Scrolls only the list: scrollIntoView would also move the window itself.
  const reveal = (key: string, block: 'nearest' | 'center' = 'nearest') => {
    const list = listRef.current
    const row = list?.querySelector<HTMLElement>(
      `[data-key="${CSS.escape(key)}"]`,
    )
    if (!list || !row) return
    const rowBox = row.getBoundingClientRect()
    const listBox = list.getBoundingClientRect()
    const y = rowBox.top - listBox.top + list.scrollTop
    const h = rowBox.height
    const view = list.clientHeight
    const current = list.scrollTop
    let top: number
    if (block === 'center') top = y + h / 2 - view / 2
    else if (y < current + 4) top = y - 4
    else if (y + h > current + view - 4) top = y + h - view + 4
    else return
    list.scrollTo({ top: Math.max(0, top) })
  }
  useEffect(() => {
    if (found) reveal(found, 'center')
  }, [found])

  // Folding never animates a height. The groups and the rows' clips move by transforms
  // from where they are drawn; a folding group keeps its space (data-folding) until the
  // moves end, then the space goes at once and the browser pulls a list scrolled to its
  // end down by exactly the planned pull. The groups' wrapper clips, so no transform
  // stretches the scroll range meanwhile. A click, a scroll or a change from elsewhere
  // mid-way plans again from where everything is drawn.
  const groupsRef = useRef<HTMLDivElement>(null)
  const foldRef = useRef<FoldRun | null>(null)
  const drawnRef = useRef<Drawn | null>(null)
  const planFold = (drawn: Drawn) => {
    const list = listRef.current
    const groups = groupsRef.current
    const previous = foldRef.current
    foldRef.current = null
    if (previous) {
      window.clearTimeout(previous.timer)
      previous.animations.forEach((animation) => animation.cancel())
    }
    if (!list || !groups) return
    const sections = Array.from(groups.children) as HTMLElement[]
    const moving: HTMLElement[] = []
    for (const section of sections) {
      if (!section.classList.contains('is-collapsed'))
        delete section.dataset.folding
      const { clip, rows } = foldParts(section)
      moving.push(section)
      if (clip && rows instanceof HTMLElement) moving.push(clip, rows)
    }
    // Measured as laid out: the offsets that held the last plan come off first.
    for (const element of moving) element.style.removeProperty('transform')
    const origin = list.getBoundingClientRect().top - list.scrollTop
    const parts = sections.map((section) => {
      const { clip, rows } = foldParts(section)
      const height = clip?.offsetHeight ?? 0
      return {
        section,
        clip,
        rows,
        height,
        top: section.getBoundingClientRect().top - origin,
        folds: height > 0 && section.classList.contains('is-collapsed'),
      }
    })
    const freed = parts.reduce(
      (sum, part) => sum + (part.folds ? part.height : 0),
      0,
    )
    const pull = Math.max(
      0,
      list.scrollTop -
        Math.max(0, list.scrollHeight - freed - list.clientHeight),
    )
    const animations: Animation[] = []
    const move = (element: Element, from: number, to: number) => {
      const still = Math.abs(from - to) < 0.5
      // Held inline as well: a frame drawn before a restarted move takes over, or a
      // part that has already arrived, keeps its place instead of the laid-out one.
      if (element instanceof HTMLElement && Math.abs(still ? to : from) >= 0.5)
        element.style.transform = `translateY(${still ? to : from}px)`
      if (still) return
      animations.push(
        element.animate(
          [
            { transform: `translateY(${from}px)` },
            { transform: `translateY(${to}px)` },
          ],
          { duration: FOLD_MS, easing: FOLD_EASE, fill: 'forwards' },
        ),
      )
    }
    let above = 0
    for (const { section, clip, rows, height, top, folds } of parts) {
      const was = drawn.get(section)
      move(section, (was?.top ?? top) - top, pull - above)
      if (clip && rows && height) {
        // The clip slides over the rows, which stay put: only its edge moves.
        const from = Math.min(0, (was?.shown ?? height) - height)
        const to = folds ? -height : 0
        move(clip, from, to)
        move(rows, -from, -to)
      }
      if (folds) above += height
    }
    const run: FoldRun = {
      animations,
      scrollTop: list.scrollTop,
      folded: new Map(
        sections.map((section) => [
          section,
          section.classList.contains('is-collapsed'),
        ]),
      ),
      timer: 0,
      end: () => {
        if (foldRef.current !== run) return
        foldRef.current = null
        window.clearTimeout(run.timer)
        for (const section of sections) delete section.dataset.folding
        for (const element of moving) element.style.removeProperty('transform')
        animations.forEach((animation) => animation.cancel())
      },
    }
    foldRef.current = run
    // Scrolled since this plan: the pull it would land on is stale, so it plans again.
    const finish = () => {
      if (foldRef.current !== run) return
      if (Math.abs(list.scrollTop - run.scrollTop) >= 1)
        planFold(drawnGroups(groups, list))
      else run.end()
    }
    if (animations.length) animations[animations.length - 1].onfinish = finish
    else finish()
  }
  const toggleGroup = (
    section: HTMLElement,
    name: string,
    unfolded: boolean,
    forced: boolean,
  ) => {
    const list = listRef.current
    const groups = groupsRef.current
    const still =
      window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
      !!list?.closest('.reduce-motion')
    // A group a search or a found row holds open does not move.
    if (still) foldRef.current?.end()
    else if (!forced && list && groups) {
      drawnRef.current = drawnGroups(groups, list)
      if (unfolded) section.dataset.folding = ''
    }
    setExpanded((current) => ({ ...current, [name]: !unfolded }))
  }
  // Scrolled mid-fold: the pull at the end changes with the scroll. The fold keeps
  // moving while the list glides and plans again once the scroll rests.
  const followScroll = () => {
    const run = foldRef.current
    const list = listRef.current
    if (!run || !list || Math.abs(list.scrollTop - run.scrollTop) < 1) return
    window.clearTimeout(run.timer)
    run.timer = window.setTimeout(() => {
      if (foldRef.current === run && groupsRef.current)
        planFold(drawnGroups(groupsRef.current, list))
    }, 80)
  }
  // Plans once the new state is on the page, before it is painted.
  useLayoutEffect(() => {
    const drawn = drawnRef.current
    drawnRef.current = null
    if (drawn) {
      planFold(drawn)
      return
    }
    const run = foldRef.current
    const list = listRef.current
    const groups = groupsRef.current
    if (!run || !list || !groups) return
    const changed = Array.from(run.folded).some(
      ([section, folded]) =>
        !section.isConnected ||
        folded !== section.classList.contains('is-collapsed'),
    )
    if (!changed) return
    // A search opens every group at once; a globe click or a refresh moves on from here.
    if (needle) run.end()
    else planFold(drawnGroups(groups, list))
  })

  const sections = groups
    .map((group, index) => {
      const matching = needle
        ? group.rows.filter((row) => matches(row, needle))
        : group.rows
      const rows = sort
        ? [...matching].sort((a, b) => compareByDelay(a.delay, b.delay, timeout))
        : matching
      const forced = !!needle || rows.some((row) => row.key === found)
      const open =
        forced ||
        (expanded[group.name] ??
          (initialGroup ? group.name === initialGroup : index === 0))
      return { group, rows, open, forced }
    })
    .filter((section) => !needle || section.rows.length > 0)
  const visible = sections.flatMap((section) =>
    section.open ? section.rows.map((row) => ({ section, row })) : [],
  )
  const marked = focus ?? found

  // One node at a time: a burst of handshakes to one host is itself what some filters freeze.
  const runDeep = async (profileUid: string) => {
    const nodes = [
      ...new Set(
        visible.filter(({ row }) => row.available).map(({ row }) => row.name),
      ),
    ]
    if (deepRun || nodes.length === 0) return
    setDeepRun({ done: 0, total: nodes.length })
    for (const [index, node] of nodes.entries()) {
      if (!aliveRef.current) return
      setDeep((prev) => ({ ...prev, [node]: 'running' }))
      const result = await runNodeDeepCheck({ profileUid, node }).catch(
        () => null,
      )
      setDeep(({ [node]: _, ...rest }) =>
        result ? { ...rest, [node]: result } : rest,
      )
      setDeepRun({ done: index + 1, total: nodes.length })
      if (result?.failure === 'busy') break
    }
    setDeepRun(null)
  }

  const seconds = new Intl.NumberFormat(language, { maximumFractionDigits: 1 })
  const deepChip = (state: DeepCheck | 'running' | undefined) => {
    if (!state) return null
    if (state === 'running')
      return (
        <span className="chip chip-accent">
          {t('home.abysse.deep.running')}
        </span>
      )
    const size = Math.round(state.received / 1024)
    if (state.verdict === 'passed')
      return (
        <span className="chip chip-ok">
          {t('home.abysse.deep.passed', {
            seconds: seconds.format((state.millis ?? 0) / 1000),
          })}
        </span>
      )
    if (state.verdict === 'stalled')
      return (
        <span
          className="chip chip-bad"
          title={t('home.abysse.deep.stalledHint', { size })}
        >
          {t('home.abysse.deep.stalled', { size })}
        </span>
      )
    if (state.verdict === 'noAnswer')
      return (
        <span className="chip chip-bad">{t('home.abysse.deep.noAnswer')}</span>
      )
    return (
      <span className="chip">
        {t(
          state.failure === 'busy'
            ? 'home.abysse.deep.busy'
            : 'home.abysse.deep.unavailable',
        )}
      </span>
    )
  }

  const keyboard = (event: React.KeyboardEvent) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (!visible.length) return
      const index = visible.findIndex((item) => item.row.key === marked)
      const next =
        visible[
          Math.min(
            visible.length - 1,
            Math.max(0, index + (event.key === 'ArrowDown' ? 1 : -1)),
          )
        ]
      setFocus(next.row.key)
      onHover(next.row.code, next.row)
      reveal(next.row.key)
    } else if (event.key === 'Enter' && event.target === searchRef.current) {
      const chosen = visible.find((item) => item.row.key === marked)
      if (!chosen || pending || direct || !chosen.row.available) return
      event.preventDefault()
      onSelect(chosen.section.group.name, chosen.row)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      if (!pending) onClose()
    }
  }

  return (
    <>
      <svg
        width="0"
        height="0"
        style={{ position: 'absolute' }}
        aria-hidden="true"
      >
        <defs>
          <filter
            ref={filterRef}
            id="picker-refract"
            x="0"
            y="0"
            width="392"
            height="800"
            filterUnits="userSpaceOnUse"
            primitiveUnits="userSpaceOnUse"
            colorInterpolationFilters="sRGB"
          >
            <GlassMapPieces />
            <feDisplacementMap
              in="SourceGraphic"
              in2="map"
              scale="0"
              xChannelSelector="R"
              yChannelSelector="G"
              result="bent"
            />
            <feColorMatrix
              in="map"
              type="matrix"
              values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 1 0 0"
              result="rim"
            />
            <feComposite in="bent" in2="rim" operator="in" result="edge" />
            <feMerge>
              <feMergeNode in="SourceGraphic" />
              <feMergeNode in="edge" />
            </feMerge>
          </filter>
        </defs>
      </svg>
      <div
        ref={panelRef}
        className="picker glass"
        id="picker"
        role="dialog"
        aria-modal="false"
        aria-labelledby="picker-title"
        hidden
        onKeyDown={keyboard}
      >
        <header className="picker-head">
          <h2 id="picker-title">{t('home.abysse.servers')}</h2>
          <button
            className={`btn btn-ghost btn-sm ping-btn${checking ? ' is-running' : ''}`}
            id="ping-btn"
            type="button"
            aria-busy={checking}
            disabled={
              testing ||
              (abysse && ping.blocked) ||
              direct ||
              groups.length === 0 ||
              !!deepRun
            }
            onClick={onTest}
          >
            <OrbitaIcon name="bolt" />
            <span>
              {abysse
                ? ping.running
                  ? `${ping.completed} / ${ping.total}`
                  : ping.label
                : t('home.abysse.testDelay')}
            </span>
            <i
              className="ping-progress"
              style={{
                ['--p' as string]:
                  abysse && ping.running && ping.total
                    ? ping.completed / ping.total
                    : 0,
              }}
            />
          </button>
          {deepCheckProfile && (
            <button
              className={`icon-btn ping-btn${deepRun ? ' is-running' : ''}`}
              id="deep-btn"
              type="button"
              aria-busy={!!deepRun}
              title={
                deepRun
                  ? `${t('home.abysse.deep.title')} · ${deepRun.done} / ${deepRun.total}`
                  : t('home.abysse.deep.title')
              }
              aria-label={t('home.abysse.deep.title')}
              disabled={
                !!deepRun || checking || pending || direct || visible.length === 0
              }
              onClick={() => void runDeep(deepCheckProfile)}
            >
              <OrbitaIcon name="down" />
              <i
                className="ping-progress"
                style={{
                  ['--p' as string]: deepRun ? deepRun.done / deepRun.total : 0,
                }}
              />
            </button>
          )}
          <button
            className="icon-btn"
            id="sort-btn"
            type="button"
            aria-pressed={sort}
            title={sort ? t('home.abysse.byDelay') : t('home.abysse.defaultOrder')}
            aria-label={
              sort ? t('home.abysse.byDelay') : t('home.abysse.defaultOrder')
            }
            onClick={() => setSort(!sort)}
          >
            <OrbitaIcon name="sort" />
          </button>
          <button
            className="icon-btn"
            id="picker-close"
            type="button"
            aria-label={t('shared.actions.close')}
            disabled={pending}
            onClick={onClose}
          >
            <OrbitaIcon name="close" />
          </button>
        </header>
        <label className="search search-wide">
          <OrbitaIcon name="search" />
          <input
            ref={searchRef}
            id="picker-search"
            type="search"
            autoComplete="off"
            value={query}
            placeholder={t('home.abysse.searchServer')}
            aria-label={t('home.abysse.searchServer')}
            onChange={(event) => {
              setQuery(event.target.value)
              setFocus(null)
            }}
          />
        </label>
        {direct && (
          <div className="picker-note">{t('home.abysse.directMode')}</div>
        )}
        {error && (
          <div className="inline-error" role="alert">
            {error}
          </div>
        )}
        <div
          ref={listRef}
          className="picker-list"
          id="picker-list"
          role="listbox"
          aria-label={t('home.abysse.servers')}
          aria-busy={pending}
          onPointerLeave={() => onHover(null)}
          onScroll={followScroll}
        >
          <div className="picker-groups" ref={groupsRef}>
            {sections.map(({ group, rows, open: unfolded, forced }) => (
              <section
                className={`group${unfolded ? '' : ' is-collapsed'}`}
                key={group.name}
              >
                <button
                  className="group-head"
                  type="button"
                  aria-expanded={unfolded}
                  onClick={(event) =>
                    toggleGroup(
                      event.currentTarget.parentElement!,
                      group.name,
                      unfolded,
                      forced,
                    )
                  }
                >
                  <OrbitaIcon name="chevron-down" />
                  <strong title={group.name}>{withoutFlag(group.name)}</strong>
                  <small title={group.current}>
                    {nodeLabel(group.current, language)}
                  </small>
                </button>
                <div className="group-rows">
                  <div inert={!unfolded}>
                    {rows.map((row) => {
                      const selected = group.selected === row.name
                      const state = classifyDelay(row.delay, timeout)
                      return (
                        <button
                          key={row.key}
                          className={`srow${selected ? ' is-selected' : ''}${marked === row.key ? ' is-focus' : ''}`}
                          type="button"
                          role="option"
                          aria-selected={selected}
                          data-key={row.key}
                          disabled={pending || direct || !row.available}
                          onClick={() => onSelect(group.name, row)}
                          onPointerEnter={() => onHover(row.code, row)}
                        >
                          <Flag code={row.code} />
                          <span className="srow-name">
                            <strong title={row.name}>
                              {nodeLabel(row.name, language)}
                            </strong>
                            {(row.description ||
                              row.protocol ||
                              (deepCheckProfile && deep[row.name])) && (
                              <small>
                                {row.description && (
                                  <span
                                    className="srow-desc"
                                    title={row.description}
                                  >
                                    {row.description}
                                  </span>
                                )}
                                {row.protocol && (
                                  <span className="chip">{row.protocol}</span>
                                )}
                                {deepCheckProfile && deepChip(deep[row.name])}
                              </small>
                            )}
                          </span>
                          {state === 'testing' ? (
                            <span className="ping">
                              <span
                                className="spinner is-ping"
                                role="status"
                                aria-label={t('home.abysse.testing')}
                              />
                            </span>
                          ) : state === 'measured' ? (
                            <span
                              key={row.updatedAt}
                              className={
                                (row.updatedAt ?? 0) > openedAt
                                  ? 'ping-fresh'
                                  : undefined
                              }
                            >
                              <Ping
                                delay={row.delay}
                                unit={t('home.abysse.ms')}
                              />
                            </span>
                          ) : (
                            <span
                              className={`ping${state === 'untested' ? '' : ' bad'}`}
                              title={
                                state === 'untested'
                                  ? t('home.abysse.noMeasurement')
                                  : undefined
                              }
                            >
                              <b>{state === 'untested' ? '—' : t('shared.labels.timeout')}</b>
                            </span>
                          )}
                          {selected && <OrbitaIcon name="check" />}
                        </button>
                      )
                    })}
                  </div>
                </div>
              </section>
            ))}
          </div>
          {sections.every((section) => section.rows.length === 0) && (
            <div className="picker-empty">{t('home.abysse.noServers')}</div>
          )}
        </div>
        <footer className="picker-foot">
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd> {t('home.abysse.pickerHints.pick')}
          </span>
          <span>
            <kbd>Enter</kbd> {t('home.abysse.pickerHints.connect')}
          </span>
          <span>
            <kbd>Esc</kbd> {t('home.abysse.pickerHints.close')}
          </span>
        </footer>
      </div>
    </>
  )
}
