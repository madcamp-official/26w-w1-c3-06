import { z } from 'zod'

export const FAILED_RECORDING_COMMENT = '이 장면의 점수를 계산하지 못했어요.' as const

export function codePointLength(value: string): number {
  let count = 0
  for (let i = 0; i < value.length; ) {
    const cp = value.codePointAt(i)
    i += cp !== undefined && cp > 0xffff ? 2 : 1
    count += 1
  }
  return count
}

function withCodePointBounds(schema: z.ZodString, min: number, max: number) {
  const withMin =
    min > 0
      ? schema.refine((value) => codePointLength(value) >= min, {
          message: `Must contain at least ${min} character(s)`,
        })
      : schema
  return withMin.refine((value) => codePointLength(value) <= max, {
    message: `Must contain at most ${max} character(s)`,
  })
}

function codePointString(min: number, max: number) {
  return withCodePointBounds(z.string(), min, max)
}

function trimmedCodePointString(min: number, max: number) {
  return withCodePointBounds(z.string().trim(), min, max)
}

const isoDatetimeSchema = z.iso.datetime({ offset: true })
const trimmedEmotionSchema = trimmedCodePointString(1, 40)
const emotionResponseSchema = codePointString(1, 40)

export const errorResponseSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
  }),
})

export const healthResponseSchema = z.object({
  status: z.literal('ok'),
  db: z.literal('ok'),
})

export const createDeviceResponseSchema = z.object({
  token: z.string().min(1),
})

export const createGamePlayerSchema = z.object({
  id: z.uuid(),
  name: trimmedCodePointString(1, 16),
})

export const createGameRequestSchema = z.object({
  id: z.uuid(),
  line: trimmedCodePointString(1, 200),
  emotions: z
    .tuple([trimmedEmotionSchema, trimmedEmotionSchema, trimmedEmotionSchema, trimmedEmotionSchema])
    .refine((items) => new Set(items).size === 4, {
      message: 'All 4 emotions must be distinct',
    }),
  players: z
    .array(createGamePlayerSchema)
    .min(2)
    .max(4)
    .refine((players) => new Set(players.map((player) => player.id)).size === players.length, {
      message: 'Player IDs must be distinct',
    }),
  consentVersion: trimmedCodePointString(1, 32),
})

export const performanceStatusSchema = z.enum(['pending', 'scoring', 'scored', 'failed'])
export const gameStatusSchema = z.enum(['playing', 'completed'])
export const scorerKindSchema = z.enum(['mock', 'gemini'])

export const performanceResponseSchema = z.object({
  id: z.uuid(),
  playerId: z.uuid(),
  roundNo: z.number().int().min(1).max(4),
  status: performanceStatusSchema,
  faceScore: z.number().int().min(0).max(50).nullable(),
  voiceScore: z.number().int().min(0).max(30).nullable(),
  actingScore: z.number().int().min(0).max(20).nullable(),
  score: z.number().int().min(0).max(100).nullable(),
  comment: codePointString(0, 35).nullable(),
  hasVideo: z.boolean(),
  hasThumbnail: z.boolean(),
  model: z.string().nullable(),
  promptVersion: z.string().nullable(),
  scoringDurationMs: z.number().int().min(0).nullable(),
  createdAt: isoDatetimeSchema,
  scoredAt: isoDatetimeSchema.nullable(),
})

export const playerSummaryResponseSchema = z.object({
  id: z.uuid(),
  position: z.number().int().min(0).max(3),
  name: codePointString(1, 16),
  totalScore: z.number().int().min(0).max(400).nullable(),
  finalRank: z.number().int().min(1).max(4).nullable(),
})

export const playerDetailResponseSchema = playerSummaryResponseSchema.extend({
  performances: z.array(performanceResponseSchema),
})

export const shareTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/)

export const shareTokenResponseSchema = z.object({
  token: shareTokenSchema,
})

export const sharedPerformanceResponseSchema = performanceResponseSchema.extend({
  videoUrl: z.string().min(1).nullable(),
})

export const sharedPlayerDetailResponseSchema = playerSummaryResponseSchema.extend({
  performances: z.array(sharedPerformanceResponseSchema),
})

const gameResponseBaseSchema = z.object({
  id: z.uuid(),
  status: gameStatusSchema,
  line: codePointString(1, 200),
  emotions: z.tuple([
    emotionResponseSchema,
    emotionResponseSchema,
    emotionResponseSchema,
    emotionResponseSchema,
  ]),
  scorer: scorerKindSchema,
  consentVersion: codePointString(1, 32),
  consentedAt: isoDatetimeSchema,
  createdAt: isoDatetimeSchema,
  completedAt: isoDatetimeSchema.nullable(),
})

export const createGameResponseSchema = gameResponseBaseSchema.extend({
  players: z.array(playerSummaryResponseSchema),
})

export const gameDetailResponseSchema = gameResponseBaseSchema.extend({
  players: z.array(playerDetailResponseSchema),
})

export const sharedGameDetailResponseSchema = gameResponseBaseSchema.extend({
  players: z.array(sharedPlayerDetailResponseSchema),
})

export const rescoreResponseSchema = z.object({
  queuedCount: z.number().int().min(0),
  performanceIds: z.array(z.uuid()),
})

export const signedMediaUrlResponseSchema = z.object({
  url: z.string().min(1),
  expiresAt: isoDatetimeSchema,
})

export const leaderboardQuerySchema = z.object({
  scope: z.enum(['device', 'all']),
  limit: z.coerce.number().int().min(1).max(100).default(50),
})

export const deviceLeaderboardItemSchema = z.strictObject({
  rank: z.number().int().min(1),
  gameId: z.uuid(),
  playerId: z.uuid(),
  name: codePointString(1, 16),
  totalScore: z.number().int().min(0).max(400),
  line: codePointString(1, 200),
  completedAt: isoDatetimeSchema,
  bestPerformanceId: z.uuid().nullable(),
  bestEmotion: emotionResponseSchema.nullable(),
})

export const publicLeaderboardItemSchema = z.strictObject({
  rank: z.number().int().min(1),
  name: codePointString(1, 16),
  totalScore: z.number().int().min(0).max(400),
  line: codePointString(1, 200),
  completedAt: isoDatetimeSchema,
})

export const deviceLeaderboardResponseSchema = z.strictObject({
  scope: z.literal('device'),
  items: z.array(deviceLeaderboardItemSchema),
})

export const publicLeaderboardResponseSchema = z.strictObject({
  scope: z.literal('all'),
  items: z.array(publicLeaderboardItemSchema),
})

export const roundParamsSchema = z.object({
  gameId: z.uuid(),
  playerId: z.uuid(),
  round: z.coerce.number().int().min(1).max(4),
})

export const gameIdParamsSchema = z.object({
  gameId: z.uuid(),
})

export const performanceIdParamsSchema = z.object({
  performanceId: z.uuid(),
})

export type ErrorResponse = z.infer<typeof errorResponseSchema>
export type HealthResponse = z.infer<typeof healthResponseSchema>
export type CreateDeviceResponse = z.infer<typeof createDeviceResponseSchema>
export type CreateGamePlayer = z.infer<typeof createGamePlayerSchema>
export type CreateGameRequest = z.infer<typeof createGameRequestSchema>
export type PerformanceStatus = z.infer<typeof performanceStatusSchema>
export type GameStatus = z.infer<typeof gameStatusSchema>
export type ScorerKind = z.infer<typeof scorerKindSchema>
export type PerformanceResponse = z.infer<typeof performanceResponseSchema>
export type PlayerSummaryResponse = z.infer<typeof playerSummaryResponseSchema>
export type PlayerDetailResponse = z.infer<typeof playerDetailResponseSchema>
export type CreateGameResponse = z.infer<typeof createGameResponseSchema>
export type GameDetailResponse = z.infer<typeof gameDetailResponseSchema>
export type ShareTokenResponse = z.infer<typeof shareTokenResponseSchema>
export type SharedPerformanceResponse = z.infer<typeof sharedPerformanceResponseSchema>
export type SharedPlayerDetailResponse = z.infer<typeof sharedPlayerDetailResponseSchema>
export type SharedGameDetailResponse = z.infer<typeof sharedGameDetailResponseSchema>
export type RescoreResponse = z.infer<typeof rescoreResponseSchema>
export type SignedMediaUrlResponse = z.infer<typeof signedMediaUrlResponseSchema>
export type LeaderboardQuery = z.infer<typeof leaderboardQuerySchema>
export type DeviceLeaderboardItem = z.infer<typeof deviceLeaderboardItemSchema>
export type PublicLeaderboardItem = z.infer<typeof publicLeaderboardItemSchema>
export type DeviceLeaderboardResponse = z.infer<typeof deviceLeaderboardResponseSchema>
export type PublicLeaderboardResponse = z.infer<typeof publicLeaderboardResponseSchema>
export type RoundParams = z.infer<typeof roundParamsSchema>
export type GameIdParams = z.infer<typeof gameIdParamsSchema>
export type PerformanceIdParams = z.infer<typeof performanceIdParamsSchema>
