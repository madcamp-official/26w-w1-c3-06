import { actorResults, rank, type ActorResult } from '../game/results'
import type { GameRecord } from '../game/machine'
import type { Emotion } from '../game/emotions'

export interface RecordRepository {
  save(record: GameRecord): Promise<void>
  list(): Promise<readonly GameRecord[]>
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
  async list() {
    const db = await open()
    return result<GameRecord[]>(db.transaction(storeName).objectStore(storeName).getAll())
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
      request = Promise.resolve().then(() => repository.save(record))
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
  emotion: Emotion
}

export interface LocalRecord extends PublicRecord {
  gameId: string
  actorResult: ActorResult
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
      actorResult,
    })),
  )
}

export function publicLeaderboard(rows: readonly LocalRecord[]) {
  const publicRows: PublicRecord[] = rows.map(({ name, total, line, completedAt, emotion }) => ({
    name, total, line, completedAt, emotion,
  }))
  return rank(publicRows, row => row.total)
}
