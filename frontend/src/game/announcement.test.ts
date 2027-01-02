import { expect, it } from 'vitest'
import { gameAnnouncement } from './announcement'
import { drawGame } from './draw'
import { createGame, type Game } from './machine'

const actors = [{ id: '1', name: '지우' }, { id: '2', name: '하람' }]
const draw = drawGame(() => 0)
const game = { ...createGame('test', actors), draw }

it('announces the draw only after the reels stop', () => {
  expect(gameAnnouncement({ ...game, phase: { kind: 'spin', since: 0 } })).toBe('')
  const result = gameAnnouncement({ ...game, phase: { kind: 'drawn', since: 0 } })
  expect(result).toContain(draw.line)
  for (const emotion of draw.emotions) expect(result).toContain(emotion.name)
})

it('follows the rotating actor order and announces the transition after the final review', () => {
  const second: Game = { ...game, round: 1, phase: { kind: 'intro', since: 1 } }
  expect(gameAnnouncement(second)).toContain('하람')
  const next = { ...second, turn: 1 }
  expect(gameAnnouncement({ ...next, phase: { kind: 'next', since: 2 } })).toContain('지우')
  expect(gameAnnouncement({ ...next, phase: { kind: 'record', since: 3, length: 5000 } })).toContain(draw.emotions[1].name)
  expect(gameAnnouncement({ ...game, round: 3, phase: { kind: 'review', since: 4 } })).toContain('배우별 결과')
})
