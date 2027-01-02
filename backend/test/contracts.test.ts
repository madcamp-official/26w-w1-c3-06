import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { ZodError } from 'zod'
import {
  codePointLength,
  createGameRequestSchema,
  deviceLeaderboardItemSchema,
  deviceLeaderboardResponseSchema,
  gameIdParamsSchema,
  leaderboardQuerySchema,
  performanceResponseSchema,
  publicLeaderboardItemSchema,
  publicLeaderboardResponseSchema,
  sharedGameDetailResponseSchema,
  shareTokenResponseSchema,
} from '../src/contracts.js'

function makeValidGameRequest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: randomUUID(),
    line: '지금 나한테 거짓말하는 거야?',
    emotions: ['분노', '수줍음', '공포', '기쁨'],
    players: [
      { id: randomUUID(), name: '수빈' },
      { id: randomUUID(), name: '정우' },
      { id: randomUUID(), name: '민수' },
    ],
    consentVersion: 'v1',
    ...overrides,
  }
}

function makeValidPerformance(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: randomUUID(),
    playerId: randomUUID(),
    roundNo: 1,
    status: 'scored',
    faceScore: 45,
    voiceScore: 24,
    actingScore: 18,
    score: 87,
    comment: '눈빛이 좋았어요.',
    hasVideo: true,
    hasThumbnail: false,
    model: 'mock-v1',
    promptVersion: 'v1',
    scoringDurationMs: 1200,
    createdAt: '2026-04-16T06:21:05.000Z',
    scoredAt: '2026-04-16T06:21:08.000+09:00',
    ...overrides,
  }
}

describe('Zod v4 contract schemas', () => {
  it('accepts RFC 4122 UUIDs from crypto.randomUUID() and rejects non-RFC UUIDs', () => {
    const validReq = makeValidGameRequest()
    expect(createGameRequestSchema.safeParse(validReq).success).toBe(true)
    expect(performanceResponseSchema.safeParse(makeValidPerformance()).success).toBe(true)

    const nonRfcUuids = [
      '11111111-1111-1111-1111-111111111111',
      '12345678-1234-0234-8234-123456789abc',
      '12345678-1234-4234-0234-123456789abc',
      'not-a-uuid',
    ]

    for (const badId of nonRfcUuids) {
      expect(gameIdParamsSchema.safeParse({ gameId: badId }).success).toBe(false)
      expect(createGameRequestSchema.safeParse(makeValidGameRequest({ id: badId })).success).toBe(
        false,
      )
      expect(performanceResponseSchema.safeParse(makeValidPerformance({ id: badId })).success).toBe(
        false,
      )
    }
  })

  it('validates ISO 8601 datetime strings with UTC Z or numeric timezone offset only', () => {
    expect(
      performanceResponseSchema.safeParse(
        makeValidPerformance({
          createdAt: '2026-04-16T06:21:05.000Z',
          scoredAt: '2026-04-16T15:21:08.000+09:00',
        }),
      ).success,
    ).toBe(true)

    expect(
      performanceResponseSchema.safeParse(
        makeValidPerformance({
          createdAt: '2026-04-16T06:21:05',
        }),
      ).success,
    ).toBe(false)

    expect(
      performanceResponseSchema.safeParse(
        makeValidPerformance({
          scoredAt: '2026-04-16 06:21:05',
        }),
      ).success,
    ).toBe(false)
  })

  it('trims whitespace before enforcing length limits and rejects whitespace-only strings', () => {
    const parsed = createGameRequestSchema.parse(
      makeValidGameRequest({
        line: '  안녕  ',
        emotions: ['  분노  ', ' 기쁨 ', ' 슬픔 ', ' 놀람 '],
        players: [
          { id: randomUUID(), name: `  ${'가'.repeat(16)}  ` },
          { id: randomUUID(), name: '  정우  ' },
          { id: randomUUID(), name: '민수' },
        ],
        consentVersion: '  v1  ',
      }),
    )

    expect(parsed.line).toBe('안녕')
    expect(parsed.emotions).toEqual(['분노', '기쁨', '슬픔', '놀람'])
    expect(parsed.players[0]?.name).toBe('가'.repeat(16))
    expect(parsed.players[1]?.name).toBe('정우')
    expect(parsed.consentVersion).toBe('v1')

    expect(createGameRequestSchema.safeParse(makeValidGameRequest({ line: '   ' })).success).toBe(
      false,
    )
    expect(
      createGameRequestSchema.safeParse(
        makeValidGameRequest({
          players: [
            { id: randomUUID(), name: '   ' },
            { id: randomUUID(), name: '정우' },
            { id: randomUUID(), name: '민수' },
          ],
        }),
      ).success,
    ).toBe(false)
    expect(
      createGameRequestSchema.safeParse(makeValidGameRequest({ consentVersion: '   ' })).success,
    ).toBe(false)
    expect(
      createGameRequestSchema.safeParse(
        makeValidGameRequest({ emotions: ['   ', '기쁨', '슬픔', '놀람'] }),
      ).success,
    ).toBe(false)
  })

  it('coerces leaderboard query limit with default 50 and rejects invalid bounds', () => {
    expect(leaderboardQuerySchema.parse({ scope: 'all' })).toEqual({ scope: 'all', limit: 50 })
    expect(leaderboardQuerySchema.parse({ scope: 'device', limit: undefined })).toEqual({
      scope: 'device',
      limit: 50,
    })
    expect(leaderboardQuerySchema.parse({ scope: 'all', limit: '25' })).toEqual({
      scope: 'all',
      limit: 25,
    })

    for (const badLimit of ['', '0', '101', '-1', '1.5', 'abc']) {
      expect(leaderboardQuerySchema.safeParse({ scope: 'all', limit: badLimit }).success).toBe(
        false,
      )
    }
  })

  it('enforces strict objects on leaderboard schemas', () => {
    const validPublicItem = {
      rank: 1,
      name: '수빈',
      totalScore: 320,
      line: '대사',
      completedAt: '2026-04-16T06:25:12.000Z',
    }
    expect(publicLeaderboardItemSchema.safeParse(validPublicItem).success).toBe(true)
    expect(
      publicLeaderboardItemSchema.safeParse({ ...validPublicItem, gameId: randomUUID() }).success,
    ).toBe(false)
    expect(
      publicLeaderboardResponseSchema.safeParse({
        scope: 'all',
        items: [validPublicItem],
        extra: true,
      }).success,
    ).toBe(false)

    const validDeviceItem = {
      ...validPublicItem,
      gameId: randomUUID(),
      playerId: randomUUID(),
      bestPerformanceId: randomUUID(),
      bestEmotion: '분노',
    }
    expect(deviceLeaderboardItemSchema.safeParse(validDeviceItem).success).toBe(true)
    expect(
      deviceLeaderboardItemSchema.safeParse({ ...validDeviceItem, deviceId: randomUUID() }).success,
    ).toBe(false)
    expect(
      deviceLeaderboardResponseSchema.safeParse({
        scope: 'device',
        items: [validDeviceItem],
        extra: true,
      }).success,
    ).toBe(false)
  })

  it('accepts 2 to 4 players and rejects 1 or 5 players', () => {
    const makePlayers = (count: number) =>
      Array.from({ length: count }, (_, idx) => ({ id: randomUUID(), name: `배우${idx + 1}` }))

    expect(
      createGameRequestSchema.safeParse(makeValidGameRequest({ players: makePlayers(1) })).success,
    ).toBe(false)
    expect(
      createGameRequestSchema.safeParse(makeValidGameRequest({ players: makePlayers(5) })).success,
    ).toBe(false)

    for (const count of [2, 3, 4]) {
      expect(
        createGameRequestSchema.safeParse(makeValidGameRequest({ players: makePlayers(count) }))
          .success,
      ).toBe(true)
    }
  })

  it('rejects oversized players arrays cleanly as ZodError', () => {
    const hugePlayers = Array.from({ length: 5000 }, (_, i) => ({
      id: randomUUID(),
      name: `p${i % 100}`,
    }))

    const start = performance.now()
    const result = createGameRequestSchema.safeParse(
      makeValidGameRequest({ players: hugePlayers }),
    )
    const elapsedMs = performance.now() - start

    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error).toBeInstanceOf(ZodError)
      expect(result.error.issues.some((issue) => issue.path[0] === 'players')).toBe(true)
    }
    expect(elapsedMs).toBeLessThan(1000)
  })

  it('measures string bounds by Unicode code points across request and response schemas', () => {
    expect(codePointLength('')).toBe(0)
    expect(codePointLength('hello')).toBe(5)
    expect(codePointLength('안녕')).toBe(2)
    expect(codePointLength('🎭'.repeat(35))).toBe(35)
    expect('🎭'.repeat(35).length).toBe(70)

    const validEmojiReq = makeValidGameRequest({
      line: `  ${'🎬'.repeat(200)}  `,
      emotions: [
        `  ${'😀'.repeat(40)}  `,
        '😢'.repeat(40),
        '😡'.repeat(40),
        '😱'.repeat(40),
      ],
      players: [
        { id: randomUUID(), name: `  ${'😀'.repeat(16)}  ` },
        { id: randomUUID(), name: '정우' },
        { id: randomUUID(), name: '민수' },
      ],
      consentVersion: `  ${'📜'.repeat(32)}  `,
    })
    const parsed = createGameRequestSchema.parse(validEmojiReq)
    expect(parsed.line).toBe('🎬'.repeat(200))
    expect(parsed.emotions[0]).toBe('😀'.repeat(40))
    expect(parsed.players[0]?.name).toBe('😀'.repeat(16))
    expect(parsed.consentVersion).toBe('📜'.repeat(32))

    expect(
      performanceResponseSchema.safeParse(makeValidPerformance({ comment: '🎭'.repeat(35) }))
        .success,
    ).toBe(true)
    expect(
      performanceResponseSchema.safeParse(makeValidPerformance({ comment: '🎭'.repeat(36) }))
        .success,
    ).toBe(false)

    expect(
      createGameRequestSchema.safeParse(makeValidGameRequest({ line: '🎬'.repeat(201) })).success,
    ).toBe(false)
    expect(
      createGameRequestSchema.safeParse(
        makeValidGameRequest({
          emotions: ['😡'.repeat(41), '기쁨', '슬픔', '놀람'],
        }),
      ).success,
    ).toBe(false)
    expect(
      createGameRequestSchema.safeParse(
        makeValidGameRequest({
          players: [
            { id: randomUUID(), name: '😀'.repeat(17) },
            { id: randomUUID(), name: '정우' },
            { id: randomUUID(), name: '민수' },
          ],
        }),
      ).success,
    ).toBe(false)
    expect(
      createGameRequestSchema.safeParse(makeValidGameRequest({ consentVersion: '📜'.repeat(33) }))
        .success,
    ).toBe(false)
  })

  it('validates share token and shared game detail schemas', () => {
    const validToken = 'aB3_cD4-eF5gH6iJ7kL8mN9oP0qR1sT2uV3wX4yZ5ab'
    expect(shareTokenResponseSchema.safeParse({ token: validToken }).success).toBe(true)
    expect(shareTokenResponseSchema.safeParse({ token: 'too-short' }).success).toBe(false)

    const validSharedGame = {
      id: randomUUID(),
      status: 'completed',
      line: '대사',
      emotions: ['분노', '기쁨', '슬픔', '놀람'],
      scorer: 'mock',
      consentVersion: 'v1',
      consentedAt: '2026-04-16T06:20:00.000Z',
      createdAt: '2026-04-16T06:20:00.000Z',
      completedAt: '2026-04-16T06:25:00.000Z',
      players: [
        {
          id: randomUUID(),
          position: 0,
          name: '수빈',
          totalScore: 87,
          finalRank: 1,
          performances: [
            {
              ...makeValidPerformance(),
              videoUrl: `/api/shared/games/${validToken}/performances/${randomUUID()}/video`,
            },
            {
              ...makeValidPerformance({ hasVideo: false }),
              videoUrl: null,
            },
          ],
        },
      ],
    }
    expect(sharedGameDetailResponseSchema.safeParse(validSharedGame).success).toBe(true)
    expect(
      sharedGameDetailResponseSchema.safeParse({
        ...validSharedGame,
        players: [
          {
            ...validSharedGame.players[0]!,
            performances: [{ ...makeValidPerformance(), videoUrl: '' }],
          },
        ],
      }).success,
    ).toBe(false)
  })
})
