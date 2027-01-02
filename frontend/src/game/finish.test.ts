import { expect, it, vi } from 'vitest'
import { rateScene, type ScoringService } from '../services/scoring'
import { saveOnce, type RecordRepository } from '../services/records'
import { emotions } from './emotions'
import { finishGame } from './finish'
import type { TakeInput } from './takes'
import { failedRating, gameReducer, skippedRating, type Game, type GameRecord, type Rating } from './machine'

const actors = [{ id: 'a', name: '지우' }, { id: 'b', name: '하람' }]
const rateWith = (score: ScoringService['score']) => (take: TakeInput) => rateScene({ score }, take, new AbortController().signal)
const good: Rating = { score: 80, comment: '좋아요' }
const scene = (actorId: string, rating: Rating, video: Blob | null = new Blob(['x'])) => ({ actorId, round: 0, emotion: emotions[0], video, lengthMs: 5000, rating })
const finished = (scenes: Game['scenes']): Game => ({
  id: 'game', actors, draw: { line: '사딸라!', emotions: [emotions[0], emotions[1], emotions[2], emotions[3]] },
  round: 3, turn: 1, scenes, phase: { kind: 'result', completedAt: 1, save: 'pending' },
})

it('scores only the failed takes again and saves the new scores', async () => {
  const score = vi.fn(async () => good)
  const save = vi.fn<(record: GameRecord) => Promise<void>>(async () => undefined)
  const game = finished([scene('a', failedRating), scene('b', { score: 30, comment: '' }), scene('b', skippedRating, null)])
  let next = game
  await expect(finishGame(game, rateWith(score), save, event => { next = gameReducer(next, event) })).resolves.toBe(true)
  expect(score).toHaveBeenCalledTimes(1)
  expect(next.scenes[0].rating).toEqual(good)
  expect(save.mock.calls[0][0].scenes.map(item => item.rating?.score)).toEqual([80, 30, 0])
})

it('keeps the takes and does not save while a score is still missing', async () => {
  const save = vi.fn(async () => undefined)
  const onRated = vi.fn()
  await expect(finishGame(finished([scene('a', failedRating)]), rateWith(async () => { throw new Error('offline') }), save, onRated)).resolves.toBe(false)
  expect(save).not.toHaveBeenCalled()
  expect(onRated).not.toHaveBeenCalled()
})

it('can save again after a failed write, and only once after a good one', async () => {
  let online = false
  const write = vi.fn(async () => { if (!online) throw new Error('full') })
  const save = saveOnce({ save: write } as unknown as RecordRepository)
  const game = finished([scene('a', good)])
  await expect(finishGame(game, rateWith(async () => good), save, () => undefined)).rejects.toThrow('full')
  const failed = gameReducer(game, { type: 'saved', ok: false })
  const again = gameReducer(failed, { type: 'retrySave' })
  expect(again.phase).toMatchObject({ kind: 'result', save: 'pending', completedAt: 1 })
  online = true
  await finishGame(again, rateWith(async () => good), save, () => undefined)
  await finishGame(again, rateWith(async () => good), save, () => undefined)
  expect(write).toHaveBeenCalledTimes(2)
})

it('replaces a failed score but never a real one', () => {
  const game = finished([scene('a', failedRating), scene('b', { score: 0, comment: '정말 0점' })])
  const rate = (from: Game, actorId: string, rating: Rating) => gameReducer(from, { type: 'rated', round: 0, actorId, rating })
  expect(rate(game, 'a', good).scenes[0].rating).toEqual(good)
  expect(rate(game, 'a', failedRating)).toBe(game)
  expect(rate(game, 'b', good)).toBe(game)
})
