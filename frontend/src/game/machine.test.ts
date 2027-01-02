import { describe, expect, it } from 'vitest'
import { drawGame, recordTime } from './draw'
import { createGame, currentActor, deadline, duration, failedRating, gameReducer, skippedRating, orderForRound, pendingRecord, type Actor, type Game } from './machine'
import { actorResults, rank, sceneScore } from './results'

const video = new Blob(['sample'], { type: 'video/webm' })
const actors = (count: number): Actor[] => Array.from({ length: count }, (_, index) => ({
  id: String(index), name: index < 2 ? '같은 이름' : String(index),
}))

function advance(game: Game) {
  return gameReducer(game, { type: 'tick', now: deadline(game.phase) ?? 10000, wallTime: 90000 })
}

function opened(count: number) {
  const initial = createGame('game', actors(count))
  const spin = gameReducer(initial, { type: 'draw', draw: drawGame(() => 0), now: 10 })
  expect(gameReducer(spin, { type: 'tick', now: 10 + duration.spin - 1, wallTime: 0 })).toBe(spin)
  expect(gameReducer(spin, { type: 'draw', draw: drawGame(() => 0.8), now: 11 })).toBe(spin)
  return advance(advance(advance(spin)))
}

function recorded(game: Game, blob: Blob | null = video) {
  return gameReducer(game, {
    type: 'recorded', round: game.round, turn: game.turn, video: blob,
    now: deadline(game.phase) ?? 0, lengthMs: 5000,
  })
}

function rated(game: Game, actorId: string, score: number) {
  return gameReducer(game, { type: 'rated', actorId, round: game.round, rating: { score, comment: '연기 평가' } })
}

describe('game flow', () => {
  it.each([2, 3, 4])('rotates %i actors through four rounds and creates one complete record', count => {
    let game = opened(count)
    expect(game.phase.kind).toBe('intro')
    for (let round = 0; round < 4; round++) {
      game = advance(game)
      const order = orderForRound(game.actors, round)
      expect(order.map(actor => actor.id)).toEqual(Array.from({ length: count }, (_, turn) => String((round + turn) % count)))
      expect(game.phase.kind).toBe('next')
      expect(game.turn).toBe(0)
      game = advance(game)
      for (let turn = 0; turn < count; turn++) {
        expect(game.phase.kind).toBe('record')
        const actor = currentActor(game)
        expect(actor.id).toBe(order[turn].id)
        const finished = recorded(game)
        expect(finished.phase.kind).toBe(turn === count - 1 ? 'scoring' : 'next')
        game = rated(finished, actor.id, 90)
        expect(rated(game, actor.id, 2)).toBe(game)
        game = advance(game)
      }
      expect(game.phase.kind).toBe('review')
      expect(pendingRecord(game)).toBeNull()
      game = advance(game)
    }
    const record = pendingRecord(game)
    expect(record?.scenes).toHaveLength(count * 4)
    expect(record?.completedAt).toBe(90000)
    expect(actorResults(record!).map(result => result.total)).toEqual(Array(count).fill(360))
    expect(rank(actorResults(record!), result => result.total).map(result => result.place)).toEqual(Array(count).fill(1))
    expect(pendingRecord(gameReducer(game, { type: 'saved', ok: true }))).toBeNull()
  })

  it('waits for late ratings only after recording and advances after a skipped take or failed scoring', () => {
    let game = advance(advance(opened(3)))
    game = advance(recorded(game))
    const previous = game
    game = rated(game, '0', 88)
    expect(game.phase).toBe(previous.phase)
    game = advance(gameReducer(recorded(game, null), { type: 'skip', now: 0 }))
    game = recorded(game)
    expect(game.phase.kind).toBe('scoring')
    expect(gameReducer(game, { type: 'tick', now: 1, wallTime: 0 })).toBe(game)
    const late = advance(game)
    expect(late.phase.kind).toBe('review')
    expect(late.scenes[2].rating).toBe(failedRating)
    expect(rated(late, '2', 75).scenes[2].rating?.score).toBe(75)
    expect(game.scenes[1]).toMatchObject({ video: null, rating: skippedRating })
    game = gameReducer(game, { type: 'rated', round: 0, actorId: '2', rating: failedRating })
    expect(advance(game).phase.kind).toBe('review')
    expect(rank(game.scenes, sceneScore).map(row => row.place)).toEqual([1, 2, 2])
  })

  it('records for as long as the line needs', () => {
    const draw = { ...drawGame(() => 0), line: '사딸라!' }
    const game = advance(advance({ ...opened(2), draw }))
    expect(game.phase).toMatchObject({ kind: 'record', length: recordTime(draw.line) })
    expect(deadline(game.phase)).toBe((game.phase as { since: number }).since + 3000)
  })

  it('repeats the same take after a lost recording and keeps exactly one scene for it', () => {
    let game = advance(recorded(advance(advance(opened(2)))))
    const actor = currentActor(game)
    const before = game.scenes
    for (const lost of [recorded(game, null), gameReducer(game, { type: 'interrupted' })]) {
      expect(lost.phase.kind).toBe('retake')
      expect(lost.scenes).toBe(before)
      expect(currentActor(lost)).toBe(actor)
      expect(advance(lost)).toBe(lost)
      expect(recorded(lost)).toBe(lost)
    }
    game = gameReducer(recorded(game, null), { type: 'retake', now: 50 })
    expect(game.phase).toEqual({ kind: 'next', since: 50 })
    game = recorded(advance(game))
    expect(game.scenes.filter(scene => scene.actorId === actor.id)).toHaveLength(1)
    expect(game.phase.kind).toBe('scoring')
    for (const type of ['retake', 'skip'] as const) expect(gameReducer(game, { type, now: 60 })).toBe(game)
  })

  it('uses stable competition ranks for ties', () => {
    const entries = [{ id: 'first', score: 90 }, { id: 'second', score: 90 }, { id: 'third', score: 80 }]
    expect(rank(entries, item => item.score).map(row => [row.item.id, row.place])).toEqual([
      ['first', 1], ['second', 1], ['third', 3],
    ])
  })
})
