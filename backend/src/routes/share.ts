import { randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import {
  gameIdParamsSchema,
  performanceIdParamsSchema,
  sharedGameDetailResponseSchema,
  shareTokenResponseSchema,
} from '../contracts.js'
import { AppError } from '../errors.js'
import type { StagedMediaFile } from '../media/storage.js'
import {
  extensionForMime,
  MAX_PHOTO_BYTES,
  MAX_VIDEO_BYTES,
  validatePhotoMedia,
  validateVideoMedia,
  type PhotoMime,
} from '../media/validation.js'
import {
  generateShareToken,
  isValidShareToken,
  MAX_SHARED_PHOTOS_PER_GAME,
  sharedPerformanceVideoUrl,
} from '../share.js'
import {
  enforceRateLimit,
  loadGameDetail,
  requireDeviceAuth,
  resolveClientIp,
  type GameRow,
  type RouteContext,
} from './context.js'
import { streamMediaFile } from './media.js'

const tokenParamSchema = z.object({
  token: z.string(),
})

const sharedVideoRawParamsSchema = z.object({
  token: z.string(),
  performanceId: z.string(),
})

interface SharedPhotoRow {
  readonly id: string
  readonly token: string
  readonly video_path: string | null
}

interface MediaPathRow {
  readonly media_path: string
  readonly media_mime: string
}

function parseShareTokenParam(params: unknown, notFoundMessage: string): string {
  const parsed = tokenParamSchema.safeParse(params)
  if (!parsed.success || !isValidShareToken(parsed.data.token)) {
    throw new AppError(404, 'NOT_FOUND', notFoundMessage)
  }
  return parsed.data.token
}

export function registerShareRoutes(app: FastifyInstance, ctx: RouteContext): void {
  app.post('/api/games/:gameId/share', async (request, reply) => {
    const auth = await requireDeviceAuth(ctx, request)
    enforceRateLimit(ctx, 'shares:ip', resolveClientIp(request, ctx.config.trustCfConnectingIp))
    enforceRateLimit(ctx, 'shares:device', auth.deviceId)

    const params = gameIdParamsSchema.parse(request.params)

    const client = await ctx.pool.connect()
    try {
      await client.query('BEGIN')

      const gameLock = await client.query<{ id: string }>(
        'SELECT id FROM games WHERE id = $1 AND device_id = $2 FOR SHARE',
        [params.gameId, auth.deviceId],
      )
      if (gameLock.rows.length === 0) {
        await client.query('ROLLBACK')
        throw new AppError(404, 'NOT_FOUND', 'Game not found')
      }

      const candidateToken = generateShareToken()
      const insertRes = await client.query<{ token: string }>(
        `INSERT INTO game_shares (game_id, token)
         VALUES ($1, $2)
         ON CONFLICT (game_id) DO NOTHING
         RETURNING token`,
        [params.gameId, candidateToken],
      )
      const inserted = insertRes.rows[0]
      if (inserted) {
        await client.query('COMMIT')
        return reply.status(201).send(shareTokenResponseSchema.parse({ token: inserted.token }))
      }

      const existingRes = await client.query<{ token: string }>(
        'SELECT token FROM game_shares WHERE game_id = $1',
        [params.gameId],
      )
      await client.query('COMMIT')
      const existing = existingRes.rows[0]
      if (!existing) {
        throw new AppError(404, 'NOT_FOUND', 'Game not found')
      }
      return reply.status(200).send(shareTokenResponseSchema.parse({ token: existing.token }))
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined)
      throw err
    } finally {
      client.release()
    }
  })

  app.get('/api/shared/games/:token', async (request, reply) => {
    const token = parseShareTokenParam(request.params, 'Shared game not found')

    const gameRes = await ctx.pool.query<GameRow>(
      `SELECT g.*
       FROM game_shares gs
       JOIN games g ON g.id = gs.game_id
       WHERE gs.token = $1`,
      [token],
    )
    const game = gameRes.rows[0]
    if (!game) {
      throw new AppError(404, 'NOT_FOUND', 'Shared game not found')
    }

    const detail = await loadGameDetail(ctx.pool, game)
    const sharedDetail = sharedGameDetailResponseSchema.parse({
      ...detail,
      players: detail.players.map((player) => ({
        ...player,
        performances: player.performances.map((perf) => ({
          ...perf,
          videoUrl: perf.hasVideo ? sharedPerformanceVideoUrl(token, perf.id) : null,
        })),
      })),
    })

    reply.header('Cache-Control', 'no-store')
    return reply.status(200).send(sharedDetail)
  })

  app.get('/api/shared/games/:token/performances/:performanceId/video', async (request, reply) => {
    const rawParams = sharedVideoRawParamsSchema.safeParse(request.params)
    if (!rawParams.success || !isValidShareToken(rawParams.data.token)) {
      throw new AppError(404, 'NOT_FOUND', 'Shared video not found')
    }
    const { performanceId } = performanceIdParamsSchema.parse({
      performanceId: rawParams.data.performanceId,
    })

    const mediaRes = await ctx.pool.query<MediaPathRow>(
      `SELECT pf.video_path AS media_path, pf.video_mime AS media_mime
       FROM game_shares gs
       JOIN players pl ON pl.game_id = gs.game_id
       JOIN performances pf ON pf.player_id = pl.id
       WHERE gs.token = $1
         AND pf.id = $2
         AND pf.video_path IS NOT NULL
         AND pf.video_mime IS NOT NULL`,
      [rawParams.data.token, performanceId],
    )
    const media = mediaRes.rows[0]
    if (!media) {
      throw new AppError(404, 'NOT_FOUND', 'Shared video not found')
    }

    return streamMediaFile(ctx, request, reply, {
      relativePath: media.media_path,
      mimeType: media.media_mime,
      cacheControl: 'no-store',
    })
  })

  app.post('/api/games/:gameId/photos', async (request, reply) => {
    const auth = await requireDeviceAuth(ctx, request)
    enforceRateLimit(ctx, 'photos:ip', resolveClientIp(request, ctx.config.trustCfConnectingIp))
    enforceRateLimit(ctx, 'photos:device', auth.deviceId)

    const params = gameIdParamsSchema.parse(request.params)

    const ownerCheck = await ctx.pool.query<{ id: string }>(
      'SELECT id FROM games WHERE id = $1 AND device_id = $2',
      [params.gameId, auth.deviceId],
    )
    if (ownerCheck.rows.length === 0) {
      throw new AppError(404, 'NOT_FOUND', 'Game not found')
    }

    let stagedPhoto: (StagedMediaFile & { mime: PhotoMime }) | undefined
    let stagedVideo: StagedMediaFile | undefined
    const tempPaths: string[] = []
    const committedPaths: string[] = []
    let committed = false

    const commitFile = async (staged: StagedMediaFile, relativePath: string) => {
      await ctx.storage.commitFile(staged.tempPath, relativePath)
      committedPaths.push(ctx.storage.resolvePath(relativePath))
    }

    try {
      for await (const part of request.parts()) {
        if (part.type === 'field') continue

        const { fieldname } = part
        if (fieldname !== 'photo' && fieldname !== 'video') {
          part.file.resume()
          throw new AppError(400, 'VALIDATION_ERROR', 'Unexpected file field: ' + fieldname)
        }
        if (fieldname === 'photo' ? stagedPhoto : stagedVideo) {
          part.file.resume()
          throw new AppError(400, 'VALIDATION_ERROR', 'Duplicate ' + fieldname + ' file part')
        }

        const limit = fieldname === 'photo' ? MAX_PHOTO_BYTES : MAX_VIDEO_BYTES
        const staged = await ctx.storage.stageStream(part.file, limit)
        tempPaths.push(staged.tempPath)
        if (part.file.truncated) {
          throw new AppError(413, 'PAYLOAD_TOO_LARGE', 'Uploaded file exceeds maximum allowed size of ' + limit + ' bytes')
        }

        if (fieldname === 'photo') {
          stagedPhoto = { ...staged, mime: validatePhotoMedia(part.mimetype, staged.head) }
        } else {
          if (validateVideoMedia(part.mimetype, staged.head) !== 'video/mp4') {
            throw new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Shared video must be MP4')
          }
          stagedVideo = staged
        }
      }

      if (!stagedPhoto) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Missing required photo file')
      }

      const client = await ctx.pool.connect()
      try {
        await client.query('BEGIN')

        const gameLock = await client.query<{ id: string }>(
          'SELECT id FROM games WHERE id = $1 AND device_id = $2 FOR UPDATE',
          [params.gameId, auth.deviceId],
        )
        if (gameLock.rows.length === 0) {
          throw new AppError(404, 'NOT_FOUND', 'Game not found')
        }

        const duplicate = (await client.query<SharedPhotoRow>(
          'SELECT id, token, video_path FROM shared_photos WHERE game_id = $1 AND content_sha256 = $2',
          [params.gameId, stagedPhoto.sha256],
        )).rows[0]

        let photo = duplicate
        if (!photo) {
          const countRes = await client.query<{ count: number }>(
            'SELECT COUNT(*)::int AS count FROM shared_photos WHERE game_id = $1',
            [params.gameId],
          )
          if ((countRes.rows[0]?.count ?? 0) >= MAX_SHARED_PHOTOS_PER_GAME) {
            throw new AppError(409, 'CONFLICT', 'Maximum of ' + MAX_SHARED_PHOTOS_PER_GAME + ' shared photos per game reached')
          }

          const photoId = randomUUID()
          const photoRelPath = ctx.storage.photoRelativePath(params.gameId, photoId, extensionForMime(stagedPhoto.mime))
          const inserted = await client.query<SharedPhotoRow>(
            'INSERT INTO shared_photos (id, game_id, token, content_sha256, photo_path, photo_mime, byte_size) ' +
            'VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id, token, video_path',
            [photoId, params.gameId, generateShareToken(), stagedPhoto.sha256, photoRelPath, stagedPhoto.mime, stagedPhoto.size],
          )
          photo = inserted.rows[0]
          if (!photo) throw new Error('Failed to insert shared photo')
          await commitFile(stagedPhoto, photoRelPath)
        }

        if (stagedVideo && !photo.video_path) {
          const videoPath = ctx.storage.photoRelativePath(params.gameId, photo.id, extensionForMime('video/mp4'))
          await client.query(
            'UPDATE shared_photos SET video_path = $2, video_byte_size = $3 WHERE id = $1',
            [photo.id, videoPath, stagedVideo.size],
          )
          await commitFile(stagedVideo, videoPath)
        }

        await client.query('COMMIT')
        committed = true
        return reply.status(duplicate ? 200 : 201).send(shareTokenResponseSchema.parse({ token: photo.token }))
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined)
        throw err
      } finally {
        client.release()
      }
    } finally {
      const paths = committed ? tempPaths : [...tempPaths, ...committedPaths]
      await Promise.all(paths.map(file => ctx.storage.cleanupTemp(file).catch(() => undefined)))
    }
  })

  app.get('/api/shared/photos/:token', async (request, reply) => {
    const token = parseShareTokenParam(request.params, 'Shared photo not found')

    const photoRes = await ctx.pool.query<MediaPathRow>(
      `SELECT photo_path AS media_path, photo_mime AS media_mime
       FROM shared_photos
       WHERE token = $1`,
      [token],
    )
    const photo = photoRes.rows[0]
    if (!photo) {
      throw new AppError(404, 'NOT_FOUND', 'Shared photo not found')
    }

    return streamMediaFile(ctx, request, reply, {
      relativePath: photo.media_path,
      mimeType: photo.media_mime,
      cacheControl: 'no-store',
    })
  })
  app.get('/api/shared/photos/:token/video', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    const token = parseShareTokenParam(request.params, 'Shared video not found')
    const { rows } = await ctx.pool.query<{ video_path: string }>(
      'SELECT video_path FROM shared_photos WHERE token = $1 AND video_path IS NOT NULL',
      [token],
    )
    const { video_path: relativePath } = rows[0] ?? {}
    if (!relativePath) throw new AppError(404, 'NOT_FOUND', 'Shared video not found')

    return streamMediaFile(ctx, request, reply, {
      relativePath,
      mimeType: 'video/mp4',
      cacheControl: 'no-store',
    })
  })

}
