import type { Actor, GameRecord, Scene } from './machine'

export function rank<T>(items: readonly T[], score: (item: T) => number) {
  const sorted = [...items].sort((left, right) => score(right) - score(left))
  let place = 0
  return sorted.map((item, index) => {
    if (!index || score(sorted[index - 1]) !== score(item)) place = index + 1
    return { item, place }
  })
}

export const sceneScore = (scene: Scene) => scene.rating?.score ?? 0
export const scoreLabel = (scene: Scene) => scene.rating?.failed ? '채점 실패' : `${sceneScore(scene)}점`
export const unscored = (scenes: readonly Scene[]) => scenes.filter(scene => scene.rating?.failed)

export interface ActorResult {
  actor: Actor
  scenes: readonly Scene[]
  best: Scene
  total: number
  lastTake: number
}

export function actorResults(record: GameRecord): ActorResult[] {
  return record.actors.map(actor => {
    const scenes = record.scenes.filter(scene => scene.actorId === actor.id)
    return {
      actor,
      scenes,
      best: rank(scenes, sceneScore)[0].item,
      total: scenes.reduce((sum, scene) => sum + sceneScore(scene), 0),
      lastTake: record.scenes.findLastIndex(scene => scene.actorId === actor.id),
    }
  })
}

/** Overall places. Among equal totals, whoever finished first comes first. */
export function standings(record: GameRecord) {
  return rank(actorResults(record).sort((a, b) => a.lastTake - b.lastTake), result => result.total)
}

/** Everyone who shares first place, in the order of the game setup, and the rest by place. */
export function podium(record: GameRecord) {
  const places = standings(record)
  const order = (id: string) => record.actors.findIndex(actor => actor.id === id)
  return {
    winners: places.filter(({ place }) => place === 1).map(({ item }) => item).sort((a, b) => order(a.actor.id) - order(b.actor.id)),
    others: places.filter(({ place }) => place > 1),
  }
}
