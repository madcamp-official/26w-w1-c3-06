import type { GameRecord } from '../game/machine'
import { shareFilename } from '../share/shareFile'
import { ApiError, type ApiClient } from './api/client'
import type { ApiGame } from './api/types'

/** Publishing for people without this computer. */
export interface ShareService {
  /** Makes the whole game viewable and returns its address. */
  publishGame(gameId: string): Promise<string>
  /** Uploads a finished photo and returns the address for a phone. */
  publishPhoto(gameId: string, photo: Blob, video?: Blob, signal?: AbortSignal): Promise<string>
  openGame(token: string): Promise<GameRecord | null>
  openPhoto(token: string): Promise<Blob | null>
  findPhotoVideo(token: string, signal: AbortSignal): Promise<string | null>
  loadPhotoVideo(token: string, signal: AbortSignal): Promise<Blob>
}

/** Shared games carry direct video addresses, because viewers have no device token. */
type SharedGame = Omit<ApiGame, 'players'> & {
  players: readonly (Omit<ApiGame['players'][number], 'performances'> & {
    performances: readonly (ApiGame['players'][number]['performances'][number] & { videoUrl: string | null })[]
  })[]
}

const missing = (error: unknown) => {
  if (error instanceof ApiError && (error.status === 404 || error.status === 400)) return null
  throw error
}

export function serverShare(
  client: ApiClient,
  toRecord: (game: ApiGame, address: (performanceId: string) => Promise<string>) => GameRecord,
  origin = () => window.location.origin,
): ShareService {
  const videoPath = (token: string) => `/shared/photos/${encodeURIComponent(token)}/video`
  return {
    async publishGame(gameId) {
      const { token } = await client.request<{ token: string }>(`/games/${gameId}/share`, { method: 'POST' })
      return `${origin()}/game/${token}`
    },
    async publishPhoto(gameId, photo, video, signal) {
      const form = new FormData()
      form.set('photo', photo, shareFilename('photo', photo.type))
      if (video) form.set('video', video, shareFilename('video', video.type))
      const { token } = await client.request<{ token: string }>(`/games/${gameId}/photos`, { method: 'POST', form, signal })
      return `${origin()}/photo/${token}`
    },
    async openGame(token) {
      try {
        const game = await client.request<SharedGame>(`/shared/games/${encodeURIComponent(token)}`, { anonymous: true })
        const addresses = new Map(game.players.flatMap(player => player.performances.map(take => [take.id, take.videoUrl] as const)))
        return toRecord(game, async id => addresses.get(id) ?? '')
      } catch (error) { return missing(error) }
    },
    async openPhoto(token) {
      try {
        return await client.request<Blob>(`/shared/photos/${encodeURIComponent(token)}`, { anonymous: true, binary: true })
      } catch (error) { return missing(error) }
    },
    async findPhotoVideo(token, signal) {
      const path = videoPath(token)
      try {
        await client.request(path, { method: 'HEAD', anonymous: true, signal })
        return `${client.base}${path}`
      } catch (error) { return missing(error) }
    },
    loadPhotoVideo(token, signal) {
      return client.request<Blob>(videoPath(token), { anonymous: true, binary: true, signal })
    },
  }
}
