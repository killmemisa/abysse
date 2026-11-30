import { neutralMap } from './glass'

const PIECES = ['top', 'bottom', 'left', 'right', 'nw', 'ne', 'sw', 'se']

/**
 * The primitives a slab's map is laid from (`edgeGlassTiles`, filled by
 * `fillGlassFilter`): a flat middle, four edges and four corners merged into
 * the result `map`. Until then each piece holds the neutral texel.
 */
export function GlassMapPieces() {
  return (
    <>
      <feFlood floodColor="rgb(128, 128, 0)" result="flat" />
      {PIECES.map((name) => (
        <feImage
          key={name}
          href={neutralMap()}
          preserveAspectRatio="none"
          result={name}
        />
      ))}
      <feMerge result="map">
        <feMergeNode in="flat" />
        {PIECES.map((name) => (
          <feMergeNode key={name} in={name} />
        ))}
      </feMerge>
    </>
  )
}
