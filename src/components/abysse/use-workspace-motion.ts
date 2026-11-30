import { useLayoutEffect, type RefObject } from 'react'

const GLASS = '.glass, .server-card, .orb'
const MAX_BLOCKS = 14
// The interface's one curve (--ease-out in orbita.css).
const EASE_OUT = 'cubic-bezier(.16, 1, .3, 1)'
// These already press in through their own :active scale.
const PRESSES_ITSELF = '.btn, .orb, .server-card'
// A block that brings in its own children (the Modules cards) is left alone:
// this reveal's fade stacked over its own on the first cards, on another clock.
const REVEALS_ITSELF = '[data-own-reveal]'

/**
 * The blocks a page reveals. Only a block's own opacity may change: an ancestor
 * with opacity below 1 cuts backdrop-filter off from the scene, so a wrapper
 * around glass is opened up and its children fade instead; glass nested deeper
 * than that stays as it is.
 */
function revealBlocks(root: Element) {
  const blocks: Element[] = []
  const visit = (parent: Element, depth: number) => {
    for (const child of Array.from(parent.children)) {
      if (blocks.length >= MAX_BLOCKS) return
      if (child instanceof SVGElement && child.getAttribute('width') === '0')
        continue
      if (child.matches(REVEALS_ITSELF)) continue
      const wrapsGlass = !child.matches(GLASS) && child.querySelector(GLASS)
      if (!wrapsGlass) blocks.push(child)
      else if (depth < 2) visit(child, depth + 1)
    }
  }
  visit(root, 0)
  return blocks
}

export function useWorkspaceMotion(
  ref: RefObject<HTMLDivElement | null>,
  route: string,
  enabled: boolean,
) {
  // A layout effect, so the new page's first painted frame already holds its
  // blocks back; started a frame later, the page showed whole once and then
  // vanished into its fade.
  useLayoutEffect(() => {
    const node = ref.current
    if (!node) return
    const reduced = matchMedia('(prefers-reduced-motion: reduce)')
    let animations: Animation[] = []
    const reveal = () => {
      animations.forEach((animation) => animation.cancel())
      animations = []
      if (!enabled || reduced.matches) return
      const page = node.firstElementChild ?? node
      // Opacity only: a moved or scaled layer is drawn soft and snaps sharp at the end.
      animations = revealBlocks(page).map((block, index) =>
        block.animate([{ opacity: 0 }, { opacity: 1 }], {
          duration: 360,
          delay: Math.min(index * 35, 280),
          fill: 'backwards',
          easing: EASE_OUT,
        }),
      )
    }
    const press = (event: PointerEvent) => {
      if (!enabled || reduced.matches || event.button !== 0) return
      const button = (event.target as HTMLElement).closest('button')
      if (
        !button ||
        button.disabled ||
        button.matches(PRESSES_ITSELF) ||
        button.closest('.abysse-window-controls, .picker, [role="tab"]')
      )
        return
      button.animate([{ scale: '1' }, { scale: '.97' }, { scale: '1' }], {
        duration: 260,
        easing: EASE_OUT,
      })
    }
    document.addEventListener('pointerdown', press)
    reduced.addEventListener('change', reveal)
    reveal()
    return () => {
      animations.forEach((animation) => animation.cancel())
      document.removeEventListener('pointerdown', press)
      reduced.removeEventListener('change', reveal)
    }
  }, [ref, route, enabled])
}
