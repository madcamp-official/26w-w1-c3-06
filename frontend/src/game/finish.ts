import { rateScene, type ScoringService } from '../services/scoring'
import { pendingRecord, type Game, type GameEvent, type GameRecord } from './machine'

type Rated = Extract<GameEvent, { type: 'rated' }>

/** Scores failed takes again and saves the game once every take has a score. */
export async function finishGame(
  game: Game,
  scoring: ScoringService,
  save: (record: GameRecord) => Promise<void>,
  onRated: (event: Rated) => void,
): Promise<boolean> {
  const record = pendingRecord(game)
  if (!record) return false
  const scenes = await Promise.all(record.scenes.map(async scene => {
    if (!scene.rating?.failed || !(scene.video instanceof Blob)) return scene
    const rating = await rateScene(scoring, {
      gameId: record.id, actorId: scene.actorId, round: scene.round, line: record.line, emotion: scene.emotion, video: scene.video,
    }, new AbortController().signal)
    if (!rating.failed) onRated({ type: 'rated', round: scene.round, actorId: scene.actorId, rating })
    return { ...scene, rating }
  }))
  if (scenes.some(scene => scene.rating?.failed)) return false
  await save({ ...record, scenes })
  return true
}
