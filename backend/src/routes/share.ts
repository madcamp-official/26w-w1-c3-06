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
import {
  extensionForMime,
  MAX_PHOTO_BYTES,
  validatePhotoMedia,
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

interface StagedPhotoUpload {
  readonly tempPath: string
  readonly mime: PhotoMime
  readonly size: number
  readonly sha256: string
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

    let stagedPhoto: StagedPhotoUpload | null = null
    let committedPhotoPath: string | null = null
    let committed = false

    try {
      for await (const part of request.parts()) {
        if (part.type === 'field') {
          continue
        }

        if (part.fieldname !== 'photo') {
          part.file.resume()
          throw new AppError(400, 'VALIDATION_ERROR', `Unexpected file field: ${part.fieldname}`)
        }

        if (stagedPhoto !== null) {
          part.file.resume()
          throw new AppError(400, 'VALIDATION_ERROR', 'Duplicate photo file part')
        }

        const staged = await ctx.storage.stageStream(part.file, MAX_PHOTO_BYTES)
        if (part.file.truncated) {
          await ctx.storage.cleanupTemp(staged.tempPath)
          throw new AppError(
            413,
            'PAYLOAD_TOO_LARGE',
            `Uploaded file exceeds maximum allowed size of ${MAX_PHOTO_BYTES} bytes`,
          )
        }

        try {
          const mime = validatePhotoMedia(part.mimetype, staged.head)
          stagedPhoto = {
            tempPath: staged.tempPath,
            mime,
            size: staged.size,
            sha256: staged.sha256,
          }
        } catch (err) {
          await ctx.storage.cleanupTemp(staged.tempPath)
          throw err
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
          await client.query('ROLLBACK')
          throw new AppError(404, 'NOT_FOUND', 'Game not found')
        }

        const duplicateRes = await client.query<{ token: string }>(
          'SELECT token FROM shared_photos WHERE game_id = $1 AND content_sha256 = $2',
          [params.gameId, stagedPhoto.sha256],
        )
        const duplicate = duplicateRes.rows[0]
        if (duplicate) {
          await client.query('COMMIT')
          return reply.status(200).send(shareTokenResponseSchema.parse({ token: duplicate.token }))
        }

        const countRes = await client.query<{ count: number }>(
          'SELECT COUNT(*)::int AS count FROM shared_photos WHERE game_id = $1',
          [params.gameId],
        )
        const currentCount = countRes.rows[0]?.count ?? 0
        if (currentCount >= MAX_SHARED_PHOTOS_PER_GAME) {
          await client.query('ROLLBACK')
          throw new AppError(
            409,
            'CONFLICT',
            `Maximum of ${MAX_SHARED_PHOTOS_PER_GAME} shared photos per game reached`,
          )
        }

        const photoId = randomUUID()
        const token = generateShareToken()
        const photoRelPath = ctx.storage.photoRelativePath(
          params.gameId,
          photoId,
          extensionForMime(stagedPhoto.mime),
        )

        const insertRes = await client.query<{ token: string }>(
          `INSERT INTO shared_photos (
             id,
             game_id,
             token,
             content_sha256,
             photo_path,
             photo_mime,
             byte_size
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           RETURNING token`,
          [
            photoId,
            params.gameId,
            token,
            stagedPhoto.sha256,
            photoRelPath,
            stagedPhoto.mime,
            stagedPhoto.size,
          ],
        )
        const inserted = insertRes.rows[0]
        if (!inserted) {
          throw new Error('Failed to insert shared photo')
        }

        await ctx.storage.commitFile(stagedPhoto.tempPath, photoRelPath)
        committedPhotoPath = ctx.storage.resolvePath(photoRelPath)
        stagedPhoto = null

        await client.query('COMMIT')
        committed = true
        return reply.status(201).send(shareTokenResponseSchema.parse({ token: inserted.token }))
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined)
        throw err
      } finally {
        client.release()
      }
    } finally {
      if (stagedPhoto) {
        await ctx.storage.cleanupTemp(stagedPhoto.tempPath).catch(() => undefined)
      }
      if (!committed && committedPhotoPath) {
        await ctx.storage.cleanupTemp(committedPhotoPath).catch(() => undefined)
      }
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
}
