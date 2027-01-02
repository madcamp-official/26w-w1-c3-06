import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import { emotions } from '../game/emotions'
import type { Scene } from '../game/machine'
import { needsReloadToLoop, playFromUserGesture, replayAfterEnd, SceneVideo } from './Video'

afterEach(() => vi.unstubAllGlobals())

const sampleScene: Scene = {
  actorId: 'a1',
  round: 0,
  emotion: emotions[0],
  video: new Blob(['webm'], { type: 'video/webm' }),
  lengthMs: 5000,
  rating: null,
}

it('enables reload-to-loop only on iOS and iPadOS WebKit environments', () => {
  // Desktop Chrome, Desktop Safari, and Android Chrome keep native loop
  expect(needsReloadToLoop({
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36',
    platform: 'MacIntel',
    maxTouchPoints: 0,
  })).toBe(false)
  expect(needsReloadToLoop({
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
    platform: 'MacIntel',
    maxTouchPoints: 0,
  })).toBe(false)
  expect(needsReloadToLoop({
    userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Mobile Safari/537.36',
    platform: 'Linux armv8l',
    maxTouchPoints: 5,
  })).toBe(false)

  // iOS 27.2 Safari, iOS 18.0 Safari, iOS in-app/Chrome WebKit, and iPadOS desktop-mode Safari
  expect(needsReloadToLoop({
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Mobile/15E148 Safari/604.1',
    platform: 'iPhone',
    maxTouchPoints: 5,
  })).toBe(true)
  expect(needsReloadToLoop({
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
    platform: 'iPhone',
    maxTouchPoints: 5,
  })).toBe(true)
  expect(needsReloadToLoop({
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/135.0.0.0 Mobile/15E148 Safari/604.1',
    platform: 'iPhone',
    maxTouchPoints: 5,
  })).toBe(true)
  expect(needsReloadToLoop({
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Safari/605.1.15',
    platform: 'MacIntel',
    maxTouchPoints: 5,
  })).toBe(true)
})

it('renders native loop on desktop Chrome and omits loop on iOS Safari', () => {
  vi.stubGlobal('navigator', {
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36',
    platform: 'MacIntel',
    maxTouchPoints: 0,
  })
  const desktopHtml = renderToStaticMarkup(createElement(SceneVideo, { label: '장면', scene: sampleScene, play: true }))
  expect(desktopHtml).toMatch(/<video[^>]*\sloop(?:=""|\s|>)/)

  vi.stubGlobal('navigator', {
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Mobile/15E148 Safari/604.1',
    platform: 'iPhone',
    maxTouchPoints: 5,
  })
  const iosHtml = renderToStaticMarkup(createElement(SceneVideo, { label: '장면', scene: sampleScene, play: true }))
  expect(iosHtml).not.toMatch(/<video[^>]*\sloop(?:=""|\s|>)/)
})

it('reloads before replaying on ended and marks playback blocked if autoplay is rejected', async () => {
  const order: string[] = []
  const setBlocked = vi.fn()
  const okElement = {
    load: vi.fn(() => { order.push('load') }),
    play: vi.fn(async () => { order.push('play') }),
  }

  await replayAfterEnd(okElement, setBlocked)
  expect(order).toEqual(['load', 'play'])
  expect(setBlocked).toHaveBeenCalledWith(false)

  const blockedStates: boolean[] = []
  const rejectedElement = {
    load: vi.fn(),
    play: vi.fn(async () => { throw new DOMException('NotAllowedError') }),
  }
  await replayAfterEnd(rejectedElement, value => blockedStates.push(value))
  expect(rejectedElement.load).toHaveBeenCalledTimes(1)
  expect(blockedStates).toEqual([true])
})

it('allows manual replay via play button after autoplay rejection or ended state', async () => {
  const order: string[] = []
  const setBlocked = vi.fn()
  const endedElement = {
    ended: true,
    muted: true,
    load: vi.fn(() => {
      order.push('load')
      endedElement.ended = false
    }),
    play: vi.fn(async () => { order.push('play') }),
  }

  await playFromUserGesture(endedElement, { muted: false, reloadToLoop: true }, setBlocked)
  expect(endedElement.muted).toBe(false)
  expect(order).toEqual(['load', 'play'])
  expect(setBlocked).toHaveBeenCalledWith(false)

  const desktopElement = {
    ended: true,
    muted: true,
    load: vi.fn(),
    play: vi.fn(async () => undefined),
  }
  await playFromUserGesture(desktopElement, { muted: false, reloadToLoop: false }, setBlocked)
  expect(desktopElement.load).not.toHaveBeenCalled()
  expect(desktopElement.play).toHaveBeenCalledTimes(1)
})
