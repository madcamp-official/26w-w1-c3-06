import { expect, it } from 'vitest'
import { emotions } from './emotions'
import type { GameRecord } from './machine'
import { podium } from './results'

function game(totals: readonly number[]): GameRecord {
  const actors = totals.map((_, index) => ({ id: String(index), name: `배우${index}` }))
  return {
    id: 'game', line: '사딸라!', completedAt: 1, actors,
    // The last actor of the setup finishes first, as in the fourth round.
    scenes: [...actors].reverse().map(actor => ({
      actorId: actor.id, round: 0, emotion: emotions[0], video: null, lengthMs: 0, rating: { score: totals[Number(actor.id)], comment: '' },
    })),
  }
}

it.each([
  [[90, 80, 70, 60], ['0'], [2, 3, 4]],
  [[90, 90, 70, 60], ['0', '1'], [3, 4]],
  [[60, 90, 90, 90], ['1', '2', '3'], [4]],
  [[90, 90, 90, 90], ['0', '1', '2', '3'], []],
  [[90, 90], ['0', '1'], []],
  [[90, 80, 80], ['0'], [2, 2]],
])('splits %j into joint winners and the rest', (totals, winners, places) => {
  const result = podium(game(totals))
  expect(result.winners.map(({ actor }) => actor.id)).toEqual(winners)
  expect(result.others.map(({ place }) => place)).toEqual(places)
})
