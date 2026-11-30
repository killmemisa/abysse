import { expect, it } from 'vitest'

import { declaredCountry, nodeLabel, originCountry } from './countries'

it('draws the user in the saved country and in Russia without one', () => {
  expect(originCountry('KZ').code).toBe('KZ')
  expect(originCountry('kz').code).toBe('KZ')
  expect(originCountry(null).code).toBe('RU')
  expect(originCountry('??').code).toBe('RU')
})

it('reads the country a subscription declares in a node name', () => {
  expect(declaredCountry('🇩🇪 Germany | Frankfurt-1')).toBe('DE')
  expect(declaredCountry('Латвия, Рига')).toBe('LV')
  expect(declaredCountry('Turkey 02')).toBe('TR')
  expect(declaredCountry('DE · Berlin 2')).toBe('DE')
  expect(declaredCountry('[HK] 01')).toBe('HK')
  expect(declaredCountry('USA | 3')).toBe('US')
  expect(declaredCountry('CN2 GIA')).toBeNull()
  expect(declaredCountry('AI Optimized')).toBeNull()
  expect(declaredCountry('Reserve')).toBeNull()
})

it('names a node by its declared country in the interface language', () => {
  expect(nodeLabel('🇱🇻 Latvia | Riga-1', 'ru')).toBe('Латвия · Riga-1')
  expect(nodeLabel('🇹🇷 Turkey | Istanbul', 'ru')).toBe('Турция · Istanbul')
  expect(nodeLabel('🇺🇸 US | New York', 'en')).toBe('United States · New York')
  expect(nodeLabel('🇮🇳 Server in Mumbai', 'ru')).toBe('Индия · Server in Mumbai')
  expect(nodeLabel('Reserve', 'ru')).toBe('Reserve')
})
