import { expect, it, vi } from 'vitest'
import { emotions } from '../game/emotions'
import type { GameRecord } from '../game/machine'
import { leaderboardRows, publicLeaderboard, saveOnce } from './records'

const first: GameRecord = {
  id: 'first',
  actors: [{ id: 'actor', name: '배우' }],
  line: '호박 고구마!',
  completedAt: 1,
  scenes: [{
    actorId: 'actor', emotion: emotions[0], round: 0, lengthMs: 5000,
    video: new Blob(['sample']), rating: { score: 90, comment: '비공개' },
  }],
}

it('coalesces repeat writes for the same game across effect invocations', async () => {
  const save = vi.fn(async () => undefined)
  const write = saveOnce({ save, deviceBoard: async () => [], publicBoard: async () => [], get: async () => undefined, remove: async () => undefined })
  const request = write(first)
  expect(write({ ...first })).toBe(request)
  await request
  await write(first)
  await write({ ...first, id: 'another' })
  expect(save).toHaveBeenCalledTimes(2)
})

it('ranks older ties first and sends only public fields to the public view', () => {
  const later = { ...first, id: 'last', completedAt: 100 }
  const rows = leaderboardRows([later, first])
  expect(rows.map(row => row.gameId)).toEqual(['first', 'last'])
  const publicRows = publicLeaderboard(rows)
  expect(publicRows.map(row => row.place)).toEqual([1, 1])
  expect(Object.keys(publicRows[0].item).sort()).toEqual(['completedAt', 'emotion', 'line', 'name', 'total'])
  expect(JSON.stringify(publicRows)).not.toContain('비공개')
})
