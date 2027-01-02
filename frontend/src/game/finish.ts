import { pendingRecord, type Game, type GameEvent, type GameRecord, type Rating } from './machine'
import type { TakeInput } from './takes'

type Rated = Extract<GameEvent, { type: 'rated' }>

/** Scores failed takes again and saves the game once every take has a score. */
export async function finishGame(
  game: Game,
  rate: (take: TakeInput) => Promise<Rating>,
  save: (record: GameRecord) => Promise<void>,
  onRated: (event: Rated) => void,
): Promise<boolean> {
  const record = pendingRecord(game)
  if (!record) return false
  const scenes = await Promise.all(record.scenes.map(async scene => {
    if (!scene.rating?.failed || !(scene.video instanceof Blob)) return scene
    const rating = await rate({
      gameId: record.id, actorId: scene.actorId, round: scene.round, line: record.line, emotion: scene.emotion, video: scene.video,
    })
    if (!rating.failed) onRated({ type: 'rated', round: scene.round, actorId: scene.actorId, rating })
    return { ...scene, rating }
  }))
  if (scenes.some(scene => scene.rating?.failed)) return false
  await save({ ...record, scenes })
  return true
}
