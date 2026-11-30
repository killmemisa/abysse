import { useLayoutEffect, useRef, type ReactNode } from 'react'

// The one easing of the interface (--ease-out): a glide with no overshoot.
const EASE = 'cubic-bezier(.16, 1, .3, 1)'

const stillMotion = (element: Element) =>
  matchMedia('(prefers-reduced-motion: reduce)').matches ||
  !!element.closest('.reduce-motion')

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  className,
}: {
  value: T | null
  options: readonly { value: T; label: ReactNode }[]
  onChange: (value: T) => void
  label: string
  className?: string
}) {
  const rootRef = useRef<HTMLDivElement>(null)
  // Where the highlight rests now, in the root's own coordinates.
  const placedRef = useRef<{ x: number; w: number } | null>(null)
  useLayoutEffect(() => {
    const root = rootRef.current
    const glow = root?.querySelector<HTMLElement>('.seg-glow')
    if (!root || !glow) return
    const place = (move: boolean) => {
      const active = root.querySelector<HTMLElement>('button.is-active')
      if (!active || !root.offsetParent) return
      const x = active.offsetLeft
      const w = active.offsetWidth
      let from = placedRef.current
      if (from && from.x === x && from.w === w) return
      // A highlight still on its way starts again from where it is drawn.
      const running = glow.getAnimations()
      if (from && running.length) {
        const shown = new DOMMatrixReadOnly(getComputedStyle(glow).transform)
        from = { x: shown.e, w: from.w * shown.a }
      }
      running.forEach((animation) => animation.cancel())
      placedRef.current = { x, w }
      // It rests at the tab's real width; only the move between tabs is a transform,
      // so no frame of it lays the page out again.
      glow.style.setProperty('--x', `${x}px`)
      glow.style.setProperty('--w', `${w}px`)
      if (!move || !from || !w || stillMotion(glow)) return
      glow.animate(
        [
          { transform: `translateX(${from.x}px) scaleX(${from.w / w})` },
          { transform: `translateX(${x}px) scaleX(1)` },
        ],
        {
          duration: 500,
          easing: EASE,
        },
      )
    }
    place(true)
    const observer = new ResizeObserver(() => place(false))
    observer.observe(root)
    return () => observer.disconnect()
  }, [value])

  return (
    <div
      className={className ? `segmented ${className}` : 'segmented'}
      role="tablist"
      aria-label={label}
      ref={rootRef}
    >
      <span className="seg-glow" aria-hidden="true" />
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="tab"
          className={option.value === value ? 'is-active' : ''}
          aria-selected={option.value === value}
          onClick={() => {
            if (option.value !== value) onChange(option.value)
          }}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}
