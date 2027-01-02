import { expect, it } from 'vitest'
import { emotions } from '../game/emotions'
import { failFirstRound } from './failScoring'

it('fails a first-round take twice and leaves the other rounds alone', async () => {
  const good = { score: 80, comment: '' }
  const service = failFirstRound({ score: async () => good })
  const signal = new AbortController().signal
  const take = (actorId: string, round: number) => service.score({ gameId: 'g', actorId, round, line: '', emotion: emotions[0], video: new Blob() }, signal)
  await expect(take('a', 0)).rejects.toThrow()
  await expect(take('b', 0)).rejects.toThrow()
  await expect(take('a', 1)).resolves.toBe(good)
  await expect(take('a', 0)).rejects.toThrow()
  await expect(take('a', 0)).resolves.toBe(good)
  await expect(take('b', 0)).rejects.toThrow()
})
