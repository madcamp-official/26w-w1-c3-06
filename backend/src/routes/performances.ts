import { randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import {
  FAILED_RECORDING_COMMENT,
  performanceResponseSchema,
  roundParamsSchema,
} from '../contracts.js'
import { AppError } from '../errors.js'
import {
  extensionForMime,
  MAX_THUMBNAIL_BYTES,
  MAX_VIDEO_BYTES,
  validateThumbnailMedia,
  validateVideoMedia,
  type ThumbnailMime,
  type VideoMime,
} from '../media/validation.js'
import { finalizeGameIfReady } from '../scoring/finalize.js'
import {
  enforceRateLimit,
  mapPerformanceRow,
  requireDeviceAuth,
  reserveDailyScoringQuota,
  resolveClientIp,
  type PerformanceRow,
  type RouteContext,
} from './context.js'

interface StagedUpload<TMime> {
  readonly tempPath: string
  readonly mime: TMime
}

export function registerPerformanceRoutes(app: FastifyInstance, ctx: RouteContext): void {
  app.put('/api/games/:gameId/players/:playerId/rounds/:round', async (request, reply) => {
    const auth = await requireDeviceAuth(ctx, request)
    enforceRateLimit(ctx, 'uploads:ip', resolveClientIp(request, ctx.config.trustCfConnectingIp))
    enforceRateLimit(ctx, 'uploads:device', auth.deviceId)

    const params = roundParamsSchema.parse(request.params)

    const ownerCheck = await ctx.pool.query<{ id: string }>(
      `SELECT pl.id
       FROM players pl
       JOIN games g ON g.id = pl.game_id
       WHERE g.id = $1
         AND g.device_id = $2
         AND pl.id = $3`,
      [params.gameId, auth.deviceId, params.playerId],
    )
    if (ownerCheck.rows.length === 0) {
      throw new AppError(404, 'NOT_FOUND', 'Game or player not found')
    }

    const preExisting = await ctx.pool.query<PerformanceRow>(
      'SELECT * FROM performances WHERE player_id = $1 AND round_no = $2',
      [params.playerId, params.round],
    )
    if (preExisting.rows[0]) {
      return reply
        .status(200)
        .send(performanceResponseSchema.parse(mapPerformanceRow(preExisting.rows[0])))
    }

    const quotaRes = await ctx.pool.query<{ count: number }>(
      `SELECT count
       FROM daily_scoring_usage
       WHERE usage_date = (now() AT TIME ZONE 'UTC')::date`,
    )
    const currentUsage = quotaRes.rows[0]?.count ?? 0
    if (currentUsage >= ctx.config.dailyScoringLimit) {
      throw new AppError(429, 'QUOTA_EXCEEDED', 'Daily scoring limit exceeded')
    }

    let stagedVideo: StagedUpload<VideoMime> | null = null
    let stagedThumbnail: StagedUpload<ThumbnailMime> | null = null
    let committedVideoPath: string | null = null
    let committedThumbnailPath: string | null = null
    let committed = false

    try {
      for await (const part of request.parts()) {
        if (part.type === 'field') {
          continue
        }

        if (part.fieldname === 'video') {
          if (stagedVideo !== null) {
            part.file.resume()
            throw new AppError(400, 'VALIDATION_ERROR', 'Duplicate video file part')
          }

          const staged = await ctx.storage.stageStream(part.file, MAX_VIDEO_BYTES)
          if (part.file.truncated) {
            await ctx.storage.cleanupTemp(staged.tempPath)
            throw new AppError(
              413,
              'PAYLOAD_TOO_LARGE',
              `Uploaded file exceeds maximum allowed size of ${MAX_VIDEO_BYTES} bytes`,
            )
          }

          try {
            const mime = validateVideoMedia(part.mimetype, staged.head)
            stagedVideo = { tempPath: staged.tempPath, mime }
          } catch (err) {
            await ctx.storage.cleanupTemp(staged.tempPath)
            throw err
          }
          continue
        }

        if (part.fieldname === 'thumbnail') {
          if (stagedThumbnail !== null) {
            part.file.resume()
            throw new AppError(400, 'VALIDATION_ERROR', 'Duplicate thumbnail file part')
          }

          const staged = await ctx.storage.stageStream(part.file, MAX_THUMBNAIL_BYTES)
          if (part.file.truncated) {
            await ctx.storage.cleanupTemp(staged.tempPath)
            throw new AppError(
              413,
              'PAYLOAD_TOO_LARGE',
              `Uploaded file exceeds maximum allowed size of ${MAX_THUMBNAIL_BYTES} bytes`,
            )
          }

          try {
            const mime = validateThumbnailMedia(part.mimetype, staged.head)
            stagedThumbnail = { tempPath: staged.tempPath, mime }
          } catch (err) {
            await ctx.storage.cleanupTemp(staged.tempPath)
            throw err
          }
          continue
        }

        part.file.resume()
        throw new AppError(400, 'VALIDATION_ERROR', `Unexpected file field: ${part.fieldname}`)
      }

      if (!stagedVideo) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Missing required video file')
      }

      const client = await ctx.pool.connect()
      let insertedPerformance: PerformanceRow | null = null
      let existingPerformance: PerformanceRow | null = null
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

        const performanceId = randomUUID()
        const videoRelPath = ctx.storage.gameRelativePath(
          params.gameId,
          performanceId,
          'video',
          extensionForMime(stagedVideo.mime),
        )
        const thumbnailRelPath = stagedThumbnail
          ? ctx.storage.gameRelativePath(
              params.gameId,
              performanceId,
              'thumbnail',
              extensionForMime(stagedThumbnail.mime),
            )
          : null

        const insertRes = await client.query<PerformanceRow>(
          `INSERT INTO performances (
             id,
             player_id,
             round_no,
             status,
             video_path,
             video_mime,
             thumbnail_path,
             thumbnail_mime
           )
           VALUES ($1, $2, $3, 'pending', $4, $5, $6, $7)
           ON CONFLICT (player_id, round_no) DO NOTHING
           RETURNING *`,
          [
            performanceId,
            params.playerId,
            params.round,
            videoRelPath,
            stagedVideo.mime,
            thumbnailRelPath,
            stagedThumbnail?.mime ?? null,
          ],
        )

        const inserted = insertRes.rows[0]
        if (!inserted) {
          const existingRes = await client.query<PerformanceRow>(
            'SELECT * FROM performances WHERE player_id = $1 AND round_no = $2',
            [params.playerId, params.round],
          )
          await client.query('COMMIT')
          existingPerformance = existingRes.rows[0] ?? null
        } else {
          const reserved = await reserveDailyScoringQuota(
            client,
            1,
            ctx.config.dailyScoringLimit,
          )
          if (!reserved) {
            await client.query('ROLLBACK')
            throw new AppError(429, 'QUOTA_EXCEEDED', 'Daily scoring limit exceeded')
          }

          await ctx.storage.commitFile(stagedVideo.tempPath, videoRelPath)
          committedVideoPath = ctx.storage.resolvePath(videoRelPath)
          stagedVideo = null

          if (stagedThumbnail && thumbnailRelPath) {
            await ctx.storage.commitFile(stagedThumbnail.tempPath, thumbnailRelPath)
            committedThumbnailPath = ctx.storage.resolvePath(thumbnailRelPath)
            stagedThumbnail = null
          }

          await client.query('COMMIT')
          committed = true
          insertedPerformance = inserted
        }
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined)
        throw err
      } finally {
        client.release()
      }

      if (insertedPerformance) {
        ctx.scoringQueue.enqueue(insertedPerformance.id, params.gameId)
        return reply
          .status(202)
          .send(performanceResponseSchema.parse(mapPerformanceRow(insertedPerformance)))
      }

      if (!existingPerformance) {
        throw new AppError(404, 'NOT_FOUND', 'Game or performance not found')
      }

      return reply
        .status(200)
        .send(performanceResponseSchema.parse(mapPerformanceRow(existingPerformance)))
    } finally {
      if (stagedVideo) {
        await ctx.storage.cleanupTemp(stagedVideo.tempPath).catch(() => undefined)
      }
      if (stagedThumbnail) {
        await ctx.storage.cleanupTemp(stagedThumbnail.tempPath).catch(() => undefined)
      }
      if (!committed) {
        if (committedVideoPath) {
          await ctx.storage.cleanupTemp(committedVideoPath).catch(() => undefined)
        }
        if (committedThumbnailPath) {
          await ctx.storage.cleanupTemp(committedThumbnailPath).catch(() => undefined)
        }
      }
    }
  })

  app.put('/api/games/:gameId/players/:playerId/rounds/:round/missing', async (request, reply) => {
    const auth = await requireDeviceAuth(ctx, request)
    enforceRateLimit(ctx, 'uploads:ip', resolveClientIp(request, ctx.config.trustCfConnectingIp))
    enforceRateLimit(ctx, 'uploads:device', auth.deviceId)

    const params = roundParamsSchema.parse(request.params)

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

      const playerCheck = await client.query<{ id: string }>(
        'SELECT id FROM players WHERE id = $1 AND game_id = $2',
        [params.playerId, params.gameId],
      )
      if (playerCheck.rows.length === 0) {
        await client.query('ROLLBACK')
        throw new AppError(404, 'NOT_FOUND', 'Player not found')
      }

      const insertRes = await client.query<PerformanceRow>(
        `INSERT INTO performances (
           player_id,
           round_no,
           status,
           face_score,
           voice_score,
           acting_score,
           comment,
           scoring_duration_ms,
           scored_at
         )
         VALUES ($1, $2, 'scored', 0, 0, 0, $3, 0, now())
         ON CONFLICT (player_id, round_no) DO NOTHING
         RETURNING *`,
        [params.playerId, params.round, FAILED_RECORDING_COMMENT],
      )

      const inserted = insertRes.rows[0]
      if (!inserted) {
        const existingRes = await client.query<PerformanceRow>(
          'SELECT * FROM performances WHERE player_id = $1 AND round_no = $2',
          [params.playerId, params.round],
        )
        const existing = existingRes.rows[0]
        await client.query('COMMIT')
        if (!existing) {
          throw new AppError(404, 'NOT_FOUND', 'Performance not found')
        }
        if (existing.video_path !== null) {
          throw new AppError(
            409,
            'CONFLICT',
            'A video performance already exists for this round',
          )
        }
        return reply
          .status(200)
          .send(performanceResponseSchema.parse(mapPerformanceRow(existing)))
      }

      await finalizeGameIfReady(client, params.gameId)
      await client.query('COMMIT')

      return reply
        .status(200)
        .send(performanceResponseSchema.parse(mapPerformanceRow(inserted)))
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined)
      throw err
    } finally {
      client.release()
    }
  })
}
