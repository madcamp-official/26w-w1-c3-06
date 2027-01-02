import { actorResults, rank } from '../game/results'
import type { GameRecord, Scene } from '../game/machine'
import type { Emotion } from '../game/emotions'

export type Board<Row> = readonly { item: Row; place: number }[]

/** Shared first places go newest first, so the newest three reach the podium and older ones move to the list. */
export function newestWinnersFirst<Row extends PublicRecord>(board: Board<Row>): Board<Row> {
  const winners = board.filter(({ place }) => place === 1)
  if (winners.length < 2) return board
  return [...winners.sort((a, b) => b.item.completedAt - a.item.completedAt), ...board.filter(({ place }) => place > 1)]
}

export interface RecordRepository {
  save(record: GameRecord): Promise<void>
  /** Games played on this computer. */
  deviceBoard(): Promise<Board<LocalRecord>>
  /** Every player. Only public fields. */
  publicBoard(): Promise<Board<PublicRecord>>
  get(id: string): Promise<GameRecord | undefined>
  remove(id: string): Promise<void>
}

const storeName = 'games'
let connection: Promise<IDBDatabase> | undefined

function open(): Promise<IDBDatabase> {
  connection ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('actor-party', 1)
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore(storeName, { autoIncrement: true })
      store.createIndex('id', 'id', { unique: true })
    }
    request.onsuccess = () => {
      const db = request.result
      db.onversionchange = () => {
        db.close()
        connection = undefined
      }
      resolve(db)
    }
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(new Error('The records database is blocked.'))
  }).catch(error => {
    connection = undefined
    throw error
  })
  return connection
}

function committed(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onabort = () => reject(transaction.error)
  })
}

function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function listGames(): Promise<GameRecord[]> {
  const db = await open()
  return result<GameRecord[]>(db.transaction(storeName).objectStore(storeName).getAll())
}

export const indexedDbRecords: RecordRepository = {
  async save(record) {
    const db = await open()
    const transaction = db.transaction(storeName, 'readwrite')
    const store = transaction.objectStore(storeName)
    const lookup = store.index('id').getKey(record.id)
    lookup.onsuccess = () => {
      if (lookup.result === undefined) store.add(record)
    }
    await committed(transaction)
  },
  async deviceBoard() {
    return rank(leaderboardRows(await listGames()), row => row.total)
  },
  async publicBoard() {
    return publicLeaderboard(leaderboardRows(await listGames()))
  },
  async get(id) {
    const db = await open()
    return result<GameRecord | undefined>(db.transaction(storeName).objectStore(storeName).index('id').get(id))
  },
  async remove(id) {
    const db = await open()
    const transaction = db.transaction(storeName, 'readwrite')
    const store = transaction.objectStore(storeName)
    const lookup = store.index('id').getKey(id)
    lookup.onsuccess = () => {
      if (lookup.result !== undefined) store.delete(lookup.result)
    }
    await committed(transaction)
  },
}

export function saveOnce(repository: RecordRepository) {
  const writes = new Map<string, Promise<void>>()
  return (record: GameRecord) => {
    let request = writes.get(record.id)
    if (!request) {
      request = Promise.resolve().then(() => repository.save(record)).catch(error => {
        // Only a finished write counts. A failed one may run again.
        writes.delete(record.id)
        throw error
      })
      writes.set(record.id, request)
    }
    return request
  }
}

export interface PublicRecord {
  name: string
  total: number
  line: string
  completedAt: number
  /** Null when the service does not publish it. */
  emotion: Emotion | null
}

export interface LocalRecord extends PublicRecord {
  gameId: string
  best: Scene | null
}

export function leaderboardRows(games: readonly GameRecord[]): LocalRecord[] {
  return [...games].sort((left, right) => left.completedAt - right.completedAt).flatMap(game =>
    actorResults(game).sort((left, right) => left.lastTake - right.lastTake).map(actorResult => ({
      name: actorResult.actor.name,
      total: actorResult.total,
      line: game.line,
      completedAt: game.completedAt,
      emotion: actorResult.best.emotion,
      gameId: game.id,
      best: actorResult.best,
    })),
  )
}

export function publicLeaderboard(rows: readonly LocalRecord[]) {
  const publicRows: PublicRecord[] = rows.map(({ name, total, line, completedAt, emotion }) => ({
    name, total, line, completedAt, emotion,
  }))
  return rank(publicRows, row => row.total)
}
