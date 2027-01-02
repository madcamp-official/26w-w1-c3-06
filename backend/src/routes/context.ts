import { isIP } from 'node:net'
import type { FastifyRequest } from 'fastify'
import type { Pool, PoolClient } from 'pg'
import { authenticateDevice } from '../auth.js'
import type { AppConfig } from '../config.js'
import {
  gameDetailResponseSchema,
  type GameDetailResponse,
  type GameStatus,
  type PerformanceResponse,
  type PerformanceStatus,
  type PlayerSummaryResponse,
  type ScorerKind,
} from '../contracts.js'
import type { MediaStorage } from '../media/storage.js'
import type { RateLimitConfig, RateLimiter, RateLimitScope } from '../rate-limit.js'
import type { ScoringQueue } from '../scoring/queue.js'

export interface RouteContext {
  readonly config: AppConfig
  readonly pool: Pool
  readonly storage: MediaStorage
  readonly scoringQueue: ScoringQueue
  readonly rateLimiter: RateLimiter
  readonly rateLimits: RateLimitConfig
  readonly now: () => number
}

export interface GameRow {
  readonly id: string
  readonly device_id: string
  readonly line: string
  readonly emotions: [string, string, string, string]
  readonly player_count: number
  readonly status: GameStatus
  readonly scorer: ScorerKind
  readonly consent_version: string
  readonly consented_at: Date | string
  readonly created_at: Date | string
  readonly completed_at: Date | string | null
}

export interface PlayerRow {
  readonly id: string
  readonly game_id: string
  readonly position: number
  readonly name: string
  readonly total_score: number | null
  readonly final_rank: number | null
}

export interface PerformanceRow {
  readonly id: string
  readonly player_id: string
  readonly round_no: number
  readonly status: PerformanceStatus
  readonly face_score: number | null
  readonly voice_score: number | null
  readonly acting_score: number | null
  readonly score: number | null
  readonly comment: string | null
  readonly video_path: string | null
  readonly thumbnail_path: string | null
  readonly model: string | null
  readonly prompt_version: string | null
  readonly scoring_duration_ms: number | null
  readonly created_at: Date | string
  readonly scored_at: Date | string | null
}

export function resolveClientIp(
  request: FastifyRequest,
  trustCfConnectingIp: boolean,
): string {
  if (!trustCfConnectingIp) {
    return request.ip
  }
  const rawHeader = request.headers['cf-connecting-ip']
  if (typeof rawHeader !== 'string') {
    return request.ip
  }
  const trimmed = rawHeader.trim()
  if (trimmed.length === 0 || isIP(trimmed) === 0) {
    return request.ip
  }
  return trimmed
}

export function enforceRateLimit(
  ctx: RouteContext,
  scope: RateLimitScope,
  key: string,
): void {
  ctx.rateLimiter.assertAllowed(scope, key, ctx.rateLimits[scope], ctx.now())
}

export async function requireDeviceAuth(
  ctx: RouteContext,
  request: FastifyRequest,
): Promise<{ deviceId: string }> {
  return authenticateDevice(ctx.pool, request.headers.authorization)
}

export function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
}

export function isPgUniqueViolation(err: unknown, constraint?: string): boolean {
  if (typeof err !== 'object' || err === null || !('code' in err) || err.code !== '23505') {
    return false
  }
  if (constraint === undefined) {
    return true
  }
  return 'constraint' in err && err.constraint === constraint
}

export function mapPlayerSummaryRow(row: PlayerRow): PlayerSummaryResponse {
  return {
    id: row.id,
    position: row.position,
    name: row.name,
    totalScore: row.total_score,
    finalRank: row.final_rank,
  }
}

export function mapPerformanceRow(row: PerformanceRow): PerformanceResponse {
  return {
    id: row.id,
    playerId: row.player_id,
    roundNo: row.round_no,
    status: row.status,
    faceScore: row.face_score,
    voiceScore: row.voice_score,
    actingScore: row.acting_score,
    score: row.score,
    comment: row.comment,
    hasVideo: row.video_path !== null,
    hasThumbnail: row.thumbnail_path !== null,
    model: row.model,
    promptVersion: row.prompt_version,
    scoringDurationMs: row.scoring_duration_ms,
    createdAt: toIsoString(row.created_at),
    scoredAt: row.scored_at !== null ? toIsoString(row.scored_at) : null,
  }
}

export async function loadGameDetail(pool: Pool, game: GameRow): Promise<GameDetailResponse> {
  const playersRes = await pool.query<PlayerRow>(
    'SELECT * FROM players WHERE game_id = $1 ORDER BY position ASC',
    [game.id],
  )
  const performancesRes = await pool.query<PerformanceRow>(
    `SELECT pf.*
     FROM performances pf
     JOIN players pl ON pl.id = pf.player_id
     WHERE pl.game_id = $1
     ORDER BY pf.round_no ASC`,
    [game.id],
  )

  const byPlayer = new Map<string, PerformanceResponse[]>()
  for (const perf of performancesRes.rows) {
    const list = byPlayer.get(perf.player_id) ?? []
    list.push(mapPerformanceRow(perf))
    byPlayer.set(perf.player_id, list)
  }

  return gameDetailResponseSchema.parse({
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
}

export async function reserveDailyScoringQuota(
  client: PoolClient,
  amount: number,
  dailyLimit: number,
): Promise<boolean> {
  const result = await client.query<{ count: number }>(
    `INSERT INTO daily_scoring_usage (usage_date, count)
     SELECT (now() AT TIME ZONE 'UTC')::date, $1::int
     WHERE $1::int <= $2::int
     ON CONFLICT (usage_date) DO UPDATE
     SET count = daily_scoring_usage.count + EXCLUDED.count
     WHERE daily_scoring_usage.count + EXCLUDED.count <= $2::int
     RETURNING count`,
    [amount, dailyLimit],
  )
  return result.rows.length > 0
}
