import { expect, it } from 'vitest'

import { createIconResolver, hostIcon, iconUrl, processIcon } from './service-icons'

const resolver = createIconResolver({
  hosts: {
    'youtube.com': 'youtube',
    'googlevideo.com': 'youtube',
    'music.youtube.com': 'youtube-music',
    'github.com': 'github',
    'bbc.co.uk': 'bbc',
    'gone.example': 'not-in-the-collection',
  },
  processes: { chrome: 'google-chrome', msedge: 'microsoft-edge' },
  icons: new Set([
    'youtube',
    'youtube-music',
    'google-chrome',
    'microsoft-edge',
    'github',
    'telegram',
    'bbc',
    'max',
  ]),
})

it('gives a host the icon of its domain and of the known domains under it', () => {
  expect(resolver.host('youtube.com')).toBe('youtube')
  expect(resolver.host('www.YouTube.com.')).toBe('youtube')
  expect(resolver.host('rr3---sn-4g5e.googlevideo.com')).toBe('youtube')
  // The more specific domain wins over the one above it.
  expect(resolver.host('music.youtube.com')).toBe('youtube-music')
  expect(resolver.host('api.github.com')).toBe('github')
  expect(resolver.host('www.bbc.co.uk')).toBe('bbc')
})

it('leaves a host without an icon when nothing identifies its service', () => {
  expect(resolver.host('unknown.example')).toBeNull()
  expect(resolver.host('github.evil.example')).toBeNull()
  // A name that only resembles an icon's is not that service.
  expect(resolver.host('max.ru')).toBeNull()
  expect(resolver.host('telegram.example')).toBeNull()
  expect(resolver.host('203.0.113.7')).toBeNull()
  expect(resolver.host('2001:db8::1')).toBeNull()
  expect(resolver.host('localhost')).toBeNull()
  expect(resolver.host('gone.example')).toBeNull()
  expect(resolver.host('')).toBeNull()
})

it('gives a process the icon of its executable, whatever the host is', () => {
  expect(resolver.process('chrome.exe')).toBe('google-chrome')
  expect(resolver.process('C:\\Program Files\\Google\\Chrome\\chrome.exe')).toBe(
    'google-chrome',
  )
  expect(resolver.process('MSEdge.EXE')).toBe('microsoft-edge')
  expect(resolver.process('unknown-tool.exe')).toBeNull()
  expect(resolver.process('max.exe')).toBeNull()
  expect(resolver.process('')).toBeNull()
  // youtube.com opened in chrome.exe: two questions, two icons.
  expect([resolver.host('youtube.com'), resolver.process('chrome.exe')]).toEqual(
    ['youtube', 'google-chrome'],
  )
})

it('resolves the shipped tables against the shipped collection', () => {
  expect([hostIcon('www.youtube.com'), processIcon('chrome.exe')]).toEqual([
    'youtube',
    'google-chrome',
  ])
  expect(hostIcon('vk.com')).toBe('vk')
  expect(hostIcon('ok.ru')).toBe('odnoklassniki')
  expect(processIcon('Telegram.exe')).toBe('telegram')
  expect(iconUrl('vk')).toBe('/connection-icons/vk.webp')
  expect(iconUrl('youtube')).toBe('/connection-icons/youtube.webp')
})
