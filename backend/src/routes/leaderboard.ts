import type { FastifyInstance } from 'fastify'
import {
  deviceLeaderboardResponseSchema,
  leaderboardQuerySchema,
  publicLeaderboardResponseSchema,
} from '../contracts.js'
import { requireDeviceAuth, toIsoString, type RouteContext } from './context.js'

interface DeviceLeaderboardRow {
  readonly rank: number
  readonly game_id: string
  readonly player_id: string
  readonly name: string
  readonly total_score: number
  readonly line: string
  readonly completed_at: Date | string
  readonly best_performance_id: string | null
  readonly best_emotion: string | null
}

interface PublicLeaderboardRow {
  readonly rank: number
  readonly name: string
  readonly total_score: number
  readonly line: string
  readonly completed_at: Date | string
}

export function registerLeaderboardRoutes(app: FastifyInstance, ctx: RouteContext): void {
  app.get('/api/leaderboard', async (request, reply) => {
    const query = leaderboardQuerySchema.parse(request.query)

    if (query.scope === 'device') {
      const auth = await requireDeviceAuth(ctx, request)
      const result = await ctx.pool.query<DeviceLeaderboardRow>(
        `SELECT
           RANK() OVER (ORDER BY p.total_score DESC)::int AS rank,
           g.id AS game_id,
           p.id AS player_id,
           p.name,
           p.total_score,
           g.line,
           g.completed_at,
           best.id AS best_performance_id,
           CASE
             WHEN best.round_no IS NOT NULL THEN g.emotions[best.round_no]
             ELSE NULL
           END AS best_emotion
         FROM players p
         JOIN games g ON g.id = p.game_id
         LEFT JOIN LATERAL (
           SELECT pf.id, pf.round_no
           FROM performances pf
           WHERE pf.player_id = p.id
             AND pf.status = 'scored'
           ORDER BY pf.score DESC, pf.round_no ASC
           LIMIT 1
         ) best ON true
         WHERE g.status = 'completed'
           AND g.device_id = $1
           AND p.total_score IS NOT NULL
         ORDER BY p.total_score DESC, g.completed_at ASC, p.position ASC, p.id ASC
         LIMIT $2`,
        [auth.deviceId, query.limit],
      )

      const body = deviceLeaderboardResponseSchema.parse({
        scope: 'device',
        items: result.rows.map((row) => ({
          rank: row.rank,
          gameId: row.game_id,
          playerId: row.player_id,
          name: row.name,
          totalScore: row.total_score,
          line: row.line,
          completedAt: toIsoString(row.completed_at),
          bestPerformanceId: row.best_performance_id,
          bestEmotion: row.best_emotion,
        })),
      })
      return reply.status(200).send(body)
    }

    const result = await ctx.pool.query<PublicLeaderboardRow>(
      `SELECT
         RANK() OVER (ORDER BY p.total_score DESC)::int AS rank,
         p.name,
         p.total_score,
         g.line,
         g.completed_at
       FROM players p
       JOIN games g ON g.id = p.game_id
       WHERE g.status = 'completed'
         AND p.total_score IS NOT NULL
         AND ($1::boolean OR g.scorer <> 'mock')
       ORDER BY p.total_score DESC, g.completed_at ASC, p.position ASC, p.id ASC
       LIMIT $2`,
      [ctx.config.publicLeaderboardIncludeMock, query.limit],
    )

    const body = publicLeaderboardResponseSchema.parse({
      scope: 'all',
      items: result.rows.map((row) => ({
        rank: row.rank,
        name: row.name,
        totalScore: row.total_score,
        line: row.line,
        completedAt: toIsoString(row.completed_at),
      })),
    })
    return reply.status(200).send(body)
  })
}
