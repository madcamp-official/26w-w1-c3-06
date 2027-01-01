import type { VideoSource } from '../media/source'
import type { Draw } from './draw'
import type { Emotion } from './emotions'

export const duration = {
  spin: 3000,
  drawn: 5000,
  start: 2000,
  intro: 3000,
  record: 5000,
  next: 2000,
  review: 5000,
} as const

export interface Actor {
  id: string
  name: string
}

export interface Rating {
  score: number
  comment: string
}

export interface Scene {
  actorId: string
  round: number
  emotion: Emotion
  video: VideoSource | null
  lengthMs: number
  rating: Rating | null
}

export interface GameRecord {
  id: string
  line: string
  actors: readonly Actor[]
  scenes: readonly Scene[]
  completedAt: number
}

type Phase =
  | { kind: 'draw' | 'scoring' }
  | { kind: 'spin' | 'drawn' | 'start' | 'intro' | 'record' | 'next' | 'review'; since: number }
  | { kind: 'result'; completedAt: number; save: 'pending' | 'saved' | 'failed' }

export interface Game {
  id: string
  actors: readonly Actor[]
  draw: Draw | null
  phase: Phase
  round: number
  turn: number
  scenes: readonly Scene[]
}

export type GameEvent =
  | { type: 'draw'; draw: Draw; now: number }
  | { type: 'tick'; now: number; wallTime: number }
  | { type: 'recorded'; round: number; turn: number; video: Blob | null; lengthMs: number; now: number }
  | { type: 'rated'; round: number; actorId: string; rating: Rating }
  | { type: 'saved'; ok: boolean }

export const failedRating: Rating = { score: 0, comment: '이 장면의 점수를 계산하지 못했어요.' }

export function createGame(id: string, actors: readonly Actor[]): Game {
  return { id, actors, draw: null, phase: { kind: 'draw' }, round: 0, turn: 0, scenes: [] }
}

export function orderForRound(actors: readonly Actor[], round: number): readonly Actor[] {
  const first = round % actors.length
  return [...actors.slice(first), ...actors.slice(0, first)]
}

export function currentActor(game: Game): Actor {
  return orderForRound(game.actors, game.round)[game.turn]
}

export function roundScenes(game: Game): readonly Scene[] {
  return game.scenes.filter(scene => scene.round === game.round)
}

export function deadline(phase: Phase): number | null {
  return 'since' in phase ? phase.since + duration[phase.kind] : null
}

export function gameReducer(game: Game, event: GameEvent): Game {
  const phase = game.phase
  switch (event.type) {
    case 'draw':
      return phase.kind === 'draw'
        ? { ...game, draw: event.draw, phase: { kind: 'spin', since: event.now } }
        : game
    case 'recorded': {
      if (phase.kind !== 'record' || !game.draw || event.round !== game.round || event.turn !== game.turn) return game
      const scene: Scene = {
        actorId: currentActor(game).id,
        round: game.round,
        emotion: game.draw.emotions[game.round],
        video: event.video,
        lengthMs: event.lengthMs,
        rating: event.video ? null : failedRating,
      }
      const scenes = [...game.scenes, scene]
      if (game.turn + 1 < game.actors.length) {
        return { ...game, scenes, turn: game.turn + 1, phase: { kind: 'next', since: event.now } }
      }
      const rated = scenes.every(item => item.rating)
      return { ...game, scenes, phase: rated ? { kind: 'review', since: event.now } : { kind: 'scoring' } }
    }
    case 'rated': {
      const target = game.scenes.find(scene => scene.round === event.round && scene.actorId === event.actorId)
      if (!target || target.rating) return game
      return { ...game, scenes: game.scenes.map(scene => scene === target ? { ...scene, rating: event.rating } : scene) }
    }
    case 'saved':
      return phase.kind === 'result' && phase.save === 'pending'
        ? { ...game, phase: { ...phase, save: event.ok ? 'saved' : 'failed' } }
        : game
    case 'tick': {
      const end = deadline(phase)
      if (phase.kind === 'scoring') {
        return game.scenes.every(scene => scene.rating)
          ? { ...game, phase: { kind: 'review', since: event.now } }
          : game
      }
      if (end === null || event.now < end) return game
      const since = event.now
      switch (phase.kind) {
        case 'spin': return { ...game, phase: { kind: 'drawn', since } }
        case 'drawn': return { ...game, phase: { kind: 'start', since } }
        case 'start': return { ...game, phase: { kind: 'intro', since } }
        case 'intro':
        case 'next': return { ...game, phase: { kind: 'record', since } }
        case 'review':
          return game.round === 3
            ? { ...game, phase: { kind: 'result', completedAt: event.wallTime, save: 'pending' } }
            : { ...game, round: game.round + 1, turn: 0, phase: { kind: 'intro', since } }
        default: return game
      }
    }
  }
}

export function pendingRecord(game: Game): GameRecord | null {
  const { phase, draw } = game
  return phase.kind === 'result' && phase.save === 'pending' && draw
    ? { id: game.id, line: draw.line, actors: game.actors, scenes: game.scenes, completedAt: phase.completedAt }
    : null
}
