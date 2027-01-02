import { consentVersion } from '../game/consent'
import { findEmotion, type Emotion } from '../game/emotions'
import { orderForRound, type GameRecord, type Rating, type Scene } from '../game/machine'
import type { RemoteVideo } from '../media/source'
import { ApiError, type ApiClient } from './api/client'
import type { ApiDeviceRow, ApiGame, ApiPerformance, ApiPublicRow } from './api/types'
import type { RecordRepository } from './records'
import type { GameStart, ScoringService, Take } from './scoring'
import { serverShare } from './share'
import type { Services } from './types'

const pollMs = 1000
/** A stalled upload is dropped and sent again with more time. */
const uploadLimits = [15_000, 30_000, 45_000]
const noComment = '한줄평이 없습니다.'

function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason)
      return
    }
    const stop = () => {
      clearTimeout(timer)
      reject(signal?.reason)
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stop)
      resolve()
    }, ms)
    signal?.addEventListener('abort', stop, { once: true })
  })
}

/** Every write in the API is idempotent, so network and server errors are safe to repeat. */
async function persist<T>(send: (attempt: number) => Promise<T>, signal?: AbortSignal): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await send(attempt)
    } catch (error) {
      const refused = error instanceof ApiError && error.status < 500 && error.code !== 'RATE_LIMITED'
      if (signal?.aborted || refused || attempt === 3) throw error
      await pause(error instanceof ApiError && error.retryAfterMs ? Math.min(error.retryAfterMs, 5000) : 400 * attempt, signal)
    }
  }
}

async function within<T>(ms: number, signal: AbortSignal, send: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController()
  const stop = () => controller.abort(signal.reason)
  if (signal.aborted) stop()
  signal.addEventListener('abort', stop, { once: true })
  const timer = setTimeout(() => controller.abort(new Error('The upload took too long.')), ms)
  try {
    return await send(controller.signal)
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', stop)
  }
}

const unknownEmotion = (name: string): Emotion => ({ id: 0, name, category: '캐릭터', color: '#6a5e8e' })

export function serverServices(client: ApiClient, { sharing = false } = {}): Services {
  const starts = new Map<string, GameStart>()
  const created = new Map<string, Promise<unknown>>()
  const uploaded = new Set<string>()

  // A failed creation is forgotten, so the next take tries again.
  function create(gameId: string): Promise<unknown> {
    const known = created.get(gameId)
    if (known) return known
    const start = starts.get(gameId)
    if (!start) return Promise.reject(new Error('The game has not started.'))
    const request = persist(() => client.request('/games', {
      method: 'POST',
      json: {
        id: start.id,
        line: start.line,
        emotions: start.emotions.map(emotion => emotion.name),
        players: start.actors.map(({ id, name }) => ({ id, name })),
        consentVersion,
      },
    })).catch(error => {
      created.delete(gameId)
      throw error
    })
    created.set(gameId, request)
    return request
  }

  const loadGame = (id: string, signal?: AbortSignal) => persist(() => client.request<ApiGame>(`/games/${id}`, { signal }), signal)
  const takePath = (take: Take) => `/games/${take.gameId}/players/${take.actorId}/rounds/${take.round + 1}`

  const remoteVideo = (performanceId: string): RemoteVideo => ({
    url: async signal => (await client.request<{ url: string }>(`/performances/${performanceId}/video`, { signal })).url,
  })

  function rating({ score, comment, status }: ApiPerformance): Rating | null {
    return status === 'scored' && score !== null ? { score, comment: comment || noComment } : null
  }

  const scoring: ScoringService = {
    // The uploads may use 90 seconds and the server two 30-second attempts. The game does not wait for this.
    timeoutMs: 150_000,
    async begin(game) {
      starts.set(game.id, game)
      await create(game.id)
    },
    async score({ video, ...take }, signal) {
      await create(take.gameId)
      const path = takePath(take)
      const find = async () => (await loadGame(take.gameId, signal)).players.find(player => player.id === take.actorId)?.performances
        .find(item => item.roundNo === take.round + 1)
      const upload = async () => {
        const form = new FormData()
        // MediaRecorder adds codecs to the type, and the API accepts the bare MIME type.
        const type = video.type.split(';')[0]
        form.set('video', new Blob([video], { type }), type === 'video/mp4' ? 'take.mp4' : 'take.webm')
        const sent = await persist(attempt => within(uploadLimits[attempt - 1], signal,
          limited => client.request<ApiPerformance>(path, { method: 'PUT', form, signal: limited })), signal)
        uploaded.add(path)
        return sent
      }
      // Another attempt only needs the score when the video already arrived.
      let performance = (uploaded.has(path) ? await find() : undefined) ?? await upload()
      let earlier = performance.status === 'failed'
      for (;;) {
        const result = rating(performance)
        if (result) return result
        if (performance.status === 'failed') {
          // Uploads are idempotent, so a failure known right away comes from an earlier attempt.
          if (!earlier) throw new Error('The server could not score this take.')
          await persist(() => client.request(`/games/${take.gameId}/rescore`, { method: 'POST', signal }), signal)
        }
        earlier = false
        await pause(pollMs, signal)
        performance = await find() ?? performance
      }
    },
    async missing(take) {
      await create(take.gameId)
      await persist(() => client.request(`${takePath(take)}/missing`, { method: 'PUT' }))
    },
  }

  function toRecord(game: ApiGame, address?: (performanceId: string) => Promise<string>): GameRecord {
    const scenes = game.emotions.flatMap((name, round) => orderForRound(game.players, round).flatMap((player): Scene[] => {
      const take = game.players.find(({ id }) => id === player.id)?.performances.find(item => item.roundNo === round + 1)
      return take ? [{
        actorId: player.id,
        round,
        emotion: findEmotion(name) ?? unknownEmotion(name),
        video: !take.hasVideo ? null : address ? { url: () => address(take.id) } : remoteVideo(take.id),
        lengthMs: 5000,
        rating: rating(take),
      }] : []
    }))
    return {
      id: game.id,
      line: game.line,
      actors: game.players.map(({ id, name }) => ({ id, name })),
      scenes,
      completedAt: Date.parse(game.completedAt ?? game.createdAt),
    }
  }

  const records: RecordRepository = {
    // Takes are already on the server. Saving means waiting until the server closes the game.
    async save({ id }) {
      for (let attempt = 0; attempt < 30; attempt++) {
        const game = await loadGame(id)
        if (game.status === 'completed') return
        if (game.players.some(player => player.performances.some(take => take.status === 'failed'))) {
          throw new Error('Some takes have no score yet.')
        }
        await pause(pollMs)
      }
      throw new Error('The server did not finish the game.')
    },
    async deviceBoard() {
      const { items } = await client.request<{ items: readonly ApiDeviceRow[] }>('/leaderboard?scope=device&limit=100')
      return items.map(row => {
        const emotion = row.bestEmotion === null ? null : findEmotion(row.bestEmotion) ?? unknownEmotion(row.bestEmotion)
        return {
          place: row.rank,
          item: {
            name: row.name, total: row.totalScore, line: row.line, completedAt: Date.parse(row.completedAt), emotion, gameId: row.gameId,
            best: row.bestPerformanceId && emotion
              ? { actorId: row.playerId, round: 0, emotion, video: remoteVideo(row.bestPerformanceId), lengthMs: 5000, rating: null }
              : null,
          },
        }
      })
    },
    async publicBoard() {
      const { items } = await client.request<{ items: readonly ApiPublicRow[] }>('/leaderboard?scope=all&limit=100', { anonymous: true })
      return items.map(row => ({
        place: row.rank,
        item: { name: row.name, total: row.totalScore, line: row.line, completedAt: Date.parse(row.completedAt), emotion: null },
      }))
    },
    async get(id) {
      try {
        return toRecord(await loadGame(id))
      } catch (error) {
        if (error instanceof ApiError && (error.status === 404 || error.status === 400)) return undefined
        throw error
      }
    },
    async remove(id) {
      await persist(() => client.request(`/games/${id}`, { method: 'DELETE' })).catch(error => {
        if (!(error instanceof ApiError && error.status === 404)) throw error
      })
    },
  }

  return { scoring, records, share: sharing ? serverShare(client, toRecord) : undefined }
}
