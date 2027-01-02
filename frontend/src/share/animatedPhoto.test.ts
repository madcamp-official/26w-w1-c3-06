import { expect, it, vi } from 'vitest'
import { gifEncoder } from './gifEncoding'
import { fitGif, gifDelay, gifLimit } from './gifSettings'
import { photoFilename } from './photoFile'
import { frameTime } from './timing'

it('samples the middle of a still and evenly spaced centers of the middle three seconds', () => {
  expect(frameTime(5, 0, 1, 0)).toBe(2.5)
  expect(frameTime(5, 0, 24, 3)).toBe(1.0625)
  expect(frameTime(5, 23, 24, 3)).toBe(3.9375)
  expect(frameTime(1, 4, 24, 3)).toBe(0.5625)
  expect(frameTime(1, 23, 24, 3)).toBe(0.9375)
  expect(frameTime(0, 23, 24, 3)).toBe(0)
  expect(Array.from({ length: 24 }, (_, index) => gifDelay(index, 24)).reduce((sum, delay) => sum + delay, 0)).toBe(3000)
})

it('retries an oversized encode with smaller frames and less sampling', async () => {
  const fit = new Blob([new Uint8Array(gifLimit)], { type: 'image/gif' })
  const encode = vi.fn()
    .mockResolvedValueOnce('oversize')
    .mockResolvedValueOnce(new Blob([new Uint8Array(gifLimit + 1)]))
    .mockResolvedValueOnce(fit)
  await expect(fitGif(encode)).resolves.toBe(fit)
  expect(encode.mock.calls.map(([size]) => size)).toEqual([
    { width: 540, height: 960, count: 24 },
    { width: 432, height: 768, count: 20 },
    { width: 360, height: 640, count: 16 },
  ])
  const tooBig = vi.fn().mockResolvedValue('oversize')
  await expect(fitGif(tooBig)).resolves.toBeNull()
  expect(tooBig).toHaveBeenCalledTimes(3)
})

it.each([['image/gif', 'gif'], ['image/jpeg', 'jpg']])('names %s files from their blob type', (type, extension) => {
  expect(photoFilename('배우/기록', new Blob([], { type }))).toBe(`배우_기록.${extension}`)
})

it('encodes a transparent delta at its actual position and keeps the loop timing', () => {
  const first = new Uint8ClampedArray(6 * 5 * 4).fill(255)
  const second = first.slice()
  second[(3 * 6 + 4) * 4] = 0
  const gif = gifEncoder()
  gif.frame(first, 6, 5, 120)
  const nextFrame = gif.size - 1
  gif.frame(second, 6, 5, 130)
  const bytes = new Uint8Array(gif.finish()!)
  expect(new TextDecoder().decode(bytes.subarray(0, 6))).toBe('GIF89a')
  const loop = bytes.findIndex((value, i) => value === 0x21 && bytes[i + 1] === 0xff)
  expect([...bytes.subarray(loop + 14, loop + 19)]).toEqual([3, 1, 0, 0, 0])
  expect([...bytes.subarray(nextFrame, nextFrame + 18)]).toEqual([
    0x21, 0xf9, 4, 5, 13, 0, 0, 0,
    0x2c, 4, 0, 3, 0, 1, 0, 1, 0, 0x80,
  ])
})

it('returns no GIF when all frames are still', () => {
  const pixels = new Uint8ClampedArray(8).fill(255)
  const gif = gifEncoder()
  gif.frame(pixels, 2, 1, 120)
  gif.frame(pixels.slice(), 2, 1, 130)
  expect(gif.finish()).toBeNull()
})
