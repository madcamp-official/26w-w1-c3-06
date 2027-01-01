import { expect, it, vi } from 'vitest'
import { emotions } from '../game/emotions'
import { failedRating } from '../game/machine'
import { rateScene } from './scoring'

const input = { gameId: 'game', actorId: 'actor', round: 0, video: new Blob(['sample']), emotion: emotions[0], line: '호박 고구마!' }

it('normalizes service scores and limits the Korean comment', async () => {
  const signal = new AbortController().signal
  const service = { score: async () => ({ score: 106.2, comment: '가'.repeat(48) }) }
  await expect(rateScene(service, input, signal)).resolves.toEqual({ score: 100, comment: '가'.repeat(35) })
})

it('returns a fallback for rejected and stalled scoring requests', async () => {
  vi.useFakeTimers()
  try {
    const signal = new AbortController().signal
    const reject = { score: async () => { throw new Error('offline') } }
    await expect(rateScene(reject, input, signal)).resolves.toEqual(failedRating)
    const hang = { score: () => new Promise<never>(() => undefined) }
    const result = rateScene(hang, input, signal, 4000)
    await vi.advanceTimersByTimeAsync(4000)
    await expect(result).resolves.toEqual(failedRating)
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})
