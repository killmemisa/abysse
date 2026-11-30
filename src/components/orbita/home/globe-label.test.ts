import { expect, it } from 'vitest'

import { globeLabel } from './globe-label'

// One node in the Netherlands behind two transports, as subscriptions list it.
const reality = { name: '🇳🇱 Netherlands | Reality', code: 'NL', delay: 41 }
const hysteria = { name: '🇳🇱 Netherlands | Hysteria2', code: 'NL', delay: null }

it('names the server hovered in the list, whichever of one country it is', () => {
  const none = { chosen: null, chosenShown: false }
  expect(globeLabel('NL', { ...none, hovered: reality }, 'ru')).toEqual({
    title: 'Нидерланды · Reality',
    server: reality,
  })
  expect(globeLabel('NL', { ...none, hovered: hysteria }, 'ru').title).toBe(
    'Нидерланды · Hysteria2',
  )
})

it('names the chosen server of the country unless its own label shows it', () => {
  expect(
    globeLabel('NL', { hovered: null, chosen: hysteria, chosenShown: false }, 'ru')
      .title,
  ).toBe('Нидерланды · Hysteria2')
  expect(
    globeLabel('NL', { hovered: null, chosen: hysteria, chosenShown: true }, 'ru'),
  ).toEqual({ title: 'Нидерланды', server: null })
})

it('names the country when no server of it is hovered or chosen', () => {
  // The pointer has left the list for another country of the globe.
  expect(
    globeLabel('DE', { hovered: reality, chosen: hysteria, chosenShown: false }, 'ru'),
  ).toEqual({ title: 'Германия', server: null })
})
