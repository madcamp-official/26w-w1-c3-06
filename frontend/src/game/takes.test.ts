import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { emotions } from './emotions'
import { createTakeScorer } from './takes'

const input = { gameId: 'game', actorId: 'a', round: 0, line: '', emotion: emotions[0], video: new Blob(['x']) }
const good = { score: 80, comment: '좋아요' }

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

it('tries a failed take again in the background and remembers its score', async () => {
  const score = vi.fn().mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce(new Error('offline')).mockResolvedValue(good)
  const takes = createTakeScorer({ score })
  const rating = takes.rateInBackground(input, new AbortController().signal)
  await vi.advanceTimersByTimeAsync(6000)
  await expect(rating).resolves.toEqual(good)
  await expect(takes.rate(input)).resolves.toEqual(good)
  expect(score).toHaveBeenCalledTimes(3)
})

it('joins an attempt that is already running', async () => {
  const score = vi.fn(() => new Promise<typeof good>(resolve => { setTimeout(() => resolve(good), 4000) }))
  const takes = createTakeScorer({ score })
  const both = Promise.all([takes.rateInBackground(input, new AbortController().signal), takes.rate(input)])
  await vi.advanceTimersByTimeAsync(4000)
  await expect(both).resolves.toEqual([good, good])
  expect(score).toHaveBeenCalledTimes(1)
})

it('stops trying when the players leave the game', async () => {
  const score = vi.fn().mockRejectedValue(new Error('offline'))
  const session = new AbortController()
  const rating = createTakeScorer({ score }).rateInBackground(input, session.signal)
  await vi.advanceTimersByTimeAsync(500)
  session.abort()
  await vi.advanceTimersByTimeAsync(60_000)
  expect((await rating).failed).toBe(true)
  expect(score).toHaveBeenCalledTimes(1)
})
