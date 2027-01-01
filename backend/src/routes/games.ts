import type { FastifyInstance } from 'fastify'
import {
  createGameRequestSchema,
  createGameResponseSchema,
  gameDetailResponseSchema,
  gameIdParamsSchema,
  rescoreResponseSchema,
  type CreateGameRequest,
  type CreateGameResponse,
  type PerformanceResponse,
} from '../contracts.js'
import { AppError } from '../errors.js'
import {
  enforceRateLimit,
  isPgUniqueViolation,
  mapPerformanceRow,
  mapPlayerSummaryRow,
  requireDeviceAuth,
  reserveDailyScoringQuota,
  resolveClientIp,
  toIsoString,
  type GameRow,
  type PerformanceRow,
  type PlayerRow,
  type RouteContext,
} from './context.js'

function formatCreateGameResponse(game: GameRow, players: readonly PlayerRow[]): CreateGameResponse {
  return createGameResponseSchema.parse({
    id: game.id,
    status: game.status,
    line: game.line,
    emotions: game.emotions,
    scorer: game.scorer,
    consentVersion: game.consent_version,
    consentedAt: toIsoString(game.consented_at),
    createdAt: toIsoString(game.created_at),
    completedAt: game.completed_at !== null ? toIsoString(game.completed_at) : null,
    players: players.map(mapPlayerSummaryRow),
  })
}

function matchesGameRequest(
  existingGame: GameRow,
  existingPlayers: readonly PlayerRow[],
  req: CreateGameRequest,
): boolean {
  if (
    existingGame.line !== req.line ||
    existingGame.consent_version !== req.consentVersion ||
    existingGame.emotions.length !== req.emotions.length
  ) {
    return false
  }
  for (let i = 0; i < req.emotions.length; i++) {
    if (existingGame.emotions[i] !== req.emotions[i]) {
      return false
    }
  }
  if (existingPlayers.length !== req.players.length) {
    return false
  }
  for (let i = 0; i < req.players.length; i++) {
    const existingPlayer = existingPlayers[i]
    const reqPlayer = req.players[i]
    if (
      !existingPlayer ||
      !reqPlayer ||
      existingPlayer.id !== reqPlayer.id ||
      existingPlayer.name !== reqPlayer.name ||
      existingPlayer.position !== i
    ) {
      return false
    }
  }
  return true
}

export function registerGameRoutes(app: FastifyInstance, ctx: RouteContext): void {
  app.post('/api/games', async (request, reply) => {
    const auth = await requireDeviceAuth(ctx, request)
    enforceRateLimit(ctx, 'games:ip', resolveClientIp(request, ctx.config.trustCfConnectingIp))
    enforceRateLimit(ctx, 'games:device', auth.deviceId)

    const body = createGameRequestSchema.parse(request.body)

    const client = await ctx.pool.connect()
    try {
      await client.query('BEGIN')
      const gameResult = await client.query<GameRow>(
        `INSERT INTO games (id, device_id, line, emotions, player_count, status, scorer, consent_version)
         VALUES ($1, $2, $3, $4, $5, 'playing', $6, $7)
         RETURNING *`,
        [
          body.id,
          auth.deviceId,
          body.line,
          body.emotions,
          body.players.length,
          ctx.config.scorer,
          body.consentVersion,
        ],
      )
      const createdGame = gameResult.rows[0]
      if (!createdGame) {
        throw new Error('Failed to insert game')
      }

      const createdPlayers: PlayerRow[] = []
      for (let i = 0; i < body.players.length; i++) {
        const player = body.players[i]
        if (!player) {
          continue
        }
        const playerResult = await client.query<PlayerRow>(
          `INSERT INTO players (id, game_id, position, name)
           VALUES ($1, $2, $3, $4)
           RETURNING *`,
          [player.id, body.id, i, player.name],
        )
        const row = playerResult.rows[0]
        if (row) {
          createdPlayers.push(row)
        }
      }

      await client.query('COMMIT')
      return reply.status(201).send(formatCreateGameResponse(createdGame, createdPlayers))
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined)

      if (isPgUniqueViolation(err, 'games_pkey')) {
        const existingGameRes = await ctx.pool.query<GameRow>(
          'SELECT * FROM games WHERE id = $1',
          [body.id],
        )
        const existingGame = existingGameRes.rows[0]
        if (!existingGame || existingGame.device_id !== auth.deviceId) {
          throw new AppError(409, 'CONFLICT', 'Game ID already exists')
        }

        const existingPlayersRes = await ctx.pool.query<PlayerRow>(
          'SELECT * FROM players WHERE game_id = $1 ORDER BY position ASC',
          [body.id],
        )
        if (!matchesGameRequest(existingGame, existingPlayersRes.rows, body)) {
          throw new AppError(409, 'CONFLICT', 'Game ID already exists with different parameters')
        }

        return reply.status(200).send(formatCreateGameResponse(existingGame, existingPlayersRes.rows))
      }

      if (isPgUniqueViolation(err, 'players_pkey')) {
        throw new AppError(409, 'CONFLICT', 'Player ID already exists')
      }

      throw err
    } finally {
      client.release()
    }
  })

  app.get('/api/games/:gameId', async (request, reply) => {
    const auth = await requireDeviceAuth(ctx, request)
    const params = gameIdParamsSchema.parse(request.params)

    const gameRes = await ctx.pool.query<GameRow>(
      'SELECT * FROM games WHERE id = $1 AND device_id = $2',
      [params.gameId, auth.deviceId],
    )
    const game = gameRes.rows[0]
    if (!game) {
      throw new AppError(404, 'NOT_FOUND', 'Game not found')
    }

    const playersRes = await ctx.pool.query<PlayerRow>(
      'SELECT * FROM players WHERE game_id = $1 ORDER BY position ASC',
      [params.gameId],
    )
    const performancesRes = await ctx.pool.query<PerformanceRow>(
      `SELECT pf.*
       FROM performances pf
       JOIN players pl ON pl.id = pf.player_id
       WHERE pl.game_id = $1
       ORDER BY pf.round_no ASC`,
      [params.gameId],
    )

    const byPlayer = new Map<string, PerformanceResponse[]>()
    for (const perf of performancesRes.rows) {
      const list = byPlayer.get(perf.player_id) ?? []
      list.push(mapPerformanceRow(perf))
      byPlayer.set(perf.player_id, list)
    }

    const response = gameDetailResponseSchema.parse({
      id: game.id,
      status: game.status,
      line: game.line,
      emotions: game.emotions,
      scorer: game.scorer,
      consentVersion: game.consent_version,
      consentedAt: toIsoString(game.consented_at),
      createdAt: toIsoString(game.created_at),
      completedAt: game.completed_at !== null ? toIsoString(game.completed_at) : null,
      players: playersRes.rows.map((player) => ({
        ...mapPlayerSummaryRow(player),
        performances: byPlayer.get(player.id) ?? [],
      })),
    })

    return reply.status(200).send(response)
  })

  app.post('/api/games/:gameId/rescore', async (request, reply) => {
    const auth = await requireDeviceAuth(ctx, request)
    enforceRateLimit(ctx, 'rescore:ip', resolveClientIp(request, ctx.config.trustCfConnectingIp))
    enforceRateLimit(ctx, 'rescore:device', auth.deviceId)

    const params = gameIdParamsSchema.parse(request.params)

    const client = await ctx.pool.connect()
    let queuedIds: string[] = []
    try {
      await client.query('BEGIN')
      const lockRes = await client.query<{ id: string }>(
        'SELECT id FROM games WHERE id = $1 AND device_id = $2 FOR UPDATE',
        [params.gameId, auth.deviceId],
      )
      if (lockRes.rows.length === 0) {
        await client.query('ROLLBACK')
        throw new AppError(404, 'NOT_FOUND', 'Game not found')
      }

      const failedRes = await client.query<{ id: string }>(
        `SELECT pf.id
         FROM performances pf
         JOIN players pl ON pl.id = pf.player_id
         WHERE pl.game_id = $1
           AND pf.status = 'failed'
           AND pf.video_path IS NOT NULL
         ORDER BY pf.created_at ASC`,
        [params.gameId],
      )
      const failedIds = failedRes.rows.map((row) => row.id)

      if (failedIds.length === 0) {
        await client.query('COMMIT')
        const emptyBody = rescoreResponseSchema.parse({ queuedCount: 0, performanceIds: [] })
        return reply.status(200).send(emptyBody)
      }

      const reserved = await reserveDailyScoringQuota(
        client,
        failedIds.length,
        ctx.config.dailyScoringLimit,
      )
      if (!reserved) {
        await client.query('ROLLBACK')
        throw new AppError(429, 'QUOTA_EXCEEDED', 'Daily scoring limit exceeded')
      }

      const updatedRes = await client.query<{ id: string }>(
        `UPDATE performances
         SET status = 'pending',
             scoring_duration_ms = NULL
         WHERE id = ANY($1::uuid[])
           AND status = 'failed'
         RETURNING id`,
        [failedIds],
      )
      const updatedSet = new Set(updatedRes.rows.map((row) => row.id))
      queuedIds = failedIds.filter((id) => updatedSet.has(id))

      await client.query('COMMIT')
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined)
      throw err
    } finally {
      client.release()
    }

    for (const perfId of queuedIds) {
      ctx.scoringQueue.enqueue(perfId, params.gameId)
    }

    const body = rescoreResponseSchema.parse({
      queuedCount: queuedIds.length,
      performanceIds: queuedIds,
    })
    return reply.status(202).send(body)
  })

  app.delete('/api/games/:gameId', async (request, reply) => {
    const auth = await requireDeviceAuth(ctx, request)
    const params = gameIdParamsSchema.parse(request.params)

    const ownerCheck = await ctx.pool.query<{ id: string }>(
      'SELECT id FROM games WHERE id = $1 AND device_id = $2',
      [params.gameId, auth.deviceId],
    )
    if (ownerCheck.rows.length === 0) {
      throw new AppError(404, 'NOT_FOUND', 'Game not found')
    }

    ctx.scoringQueue.cancelGame(params.gameId)

    const deleted = await ctx.pool.query<{ id: string }>(
      'DELETE FROM games WHERE id = $1 AND device_id = $2 RETURNING id',
      [params.gameId, auth.deviceId],
    )
    if (deleted.rows.length === 0) {
      throw new AppError(404, 'NOT_FOUND', 'Game not found')
    }

    await ctx.storage.removeGameDir(params.gameId)
    return reply.status(204).send()
  })
}
