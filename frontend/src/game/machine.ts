import type { VideoSource } from '../media/source'
import { recordTime, type Draw } from './draw'
import type { Emotion } from './emotions'

export const duration = {
  spin: 3000,
  drawn: 5000,
  start: 2000,
  intro: 3000,
  next: 5000,
  /** The longest wait for scores. Scoring goes on behind the next rounds after that. */
  scoring: 12_000,
  review: 5000,
} as const

export interface Actor {
  id: string
  name: string
}

export interface Rating {
  score: number
  comment: string
  /** Scoring did not work. The zero stands in until another attempt succeeds. */
  failed?: boolean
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
  | { kind: 'draw' | 'retake' }
  | { kind: 'spin' | 'drawn' | 'start' | 'intro' | 'next' | 'scoring' | 'review'; since: number }
  /** The length depends on the line. */
  | { kind: 'record'; since: number; length: number }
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
  | { type: 'interrupted' }
  | { type: 'retake'; now: number }
  | { type: 'skip'; now: number }
  | { type: 'rated'; round: number; actorId: string; rating: Rating }
  | { type: 'saved'; ok: boolean }
  | { type: 'retrySave' }

export const failedRating: Rating = { score: 0, comment: '이 장면의 점수를 계산하지 못했어요.', failed: true }
/** The actor chose to go on without a recording, so this zero is final. */
export const skippedRating: Rating = { score: 0, comment: '녹화하지 못한 장면이에요.' }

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
  if (phase.kind === 'record') return phase.since + phase.length
  return 'since' in phase ? phase.since + duration[phase.kind] : null
}

function finishTake(game: Game, take: Pick<Scene, 'video' | 'lengthMs' | 'rating'>, now: number): Game {
  if (!game.draw) return game
  const scenes = [...game.scenes, {
    actorId: currentActor(game).id, round: game.round, emotion: game.draw.emotions[game.round], ...take,
  }]
  if (game.turn + 1 < game.actors.length) {
    return { ...game, scenes, turn: game.turn + 1, phase: { kind: 'next', since: now } }
  }
  const rated = scenes.every(item => item.rating)
  return { ...game, scenes, phase: { kind: rated ? 'review' : 'scoring', since: now } }
}

export function gameReducer(game: Game, event: GameEvent): Game {
  const phase = game.phase
  switch (event.type) {
    case 'draw':
      return phase.kind === 'draw'
        ? { ...game, draw: event.draw, phase: { kind: 'spin', since: event.now } }
        : game
    case 'recorded':
      if (phase.kind !== 'record' || event.round !== game.round || event.turn !== game.turn) return game
      // The same actor tries again. Nothing is kept from a take without a video.
      if (!event.video) return { ...game, phase: { kind: 'retake' } }
      return finishTake(game, { video: event.video, lengthMs: event.lengthMs, rating: null }, event.now)
    case 'interrupted':
      return phase.kind === 'record' ? { ...game, phase: { kind: 'retake' } } : game
    case 'retake':
      return phase.kind === 'retake' ? { ...game, phase: { kind: 'next', since: event.now } } : game
    case 'skip':
      return phase.kind === 'retake' ? finishTake(game, { video: null, lengthMs: 0, rating: skippedRating }, event.now) : game
    case 'rated': {
      const target = game.scenes.find(scene => scene.round === event.round && scene.actorId === event.actorId)
      if (!target || (target.rating && (!target.rating.failed || event.rating.failed))) return game
      return { ...game, scenes: game.scenes.map(scene => scene === target ? { ...scene, rating: event.rating } : scene) }
    }
    case 'saved':
      return phase.kind === 'result' && phase.save === 'pending'
        ? { ...game, phase: { ...phase, save: event.ok ? 'saved' : 'failed' } }
        : game
    case 'retrySave':
      return phase.kind === 'result' && phase.save === 'failed'
        ? { ...game, phase: { ...phase, save: 'pending' } }
        : game
    case 'tick': {
      const end = deadline(phase)
      if (phase.kind === 'scoring') {
        const late = game.scenes.some(scene => !scene.rating)
        if (late && end !== null && event.now < end) return game
        return {
          ...game,
          scenes: late ? game.scenes.map(scene => scene.rating ? scene : { ...scene, rating: failedRating }) : game.scenes,
          phase: { kind: 'review', since: event.now },
        }
      }
      if (end === null || event.now < end) return game
      const since = event.now
      switch (phase.kind) {
        case 'spin': return { ...game, phase: { kind: 'drawn', since } }
        case 'drawn': return { ...game, phase: { kind: 'start', since } }
        case 'start': return { ...game, phase: { kind: 'intro', since } }
        // The first actor also gets time to step in front of the camera.
        case 'intro': return { ...game, phase: { kind: 'next', since } }
        case 'next': return game.draw ? { ...game, phase: { kind: 'record', since, length: recordTime(game.draw.line) } } : game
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
