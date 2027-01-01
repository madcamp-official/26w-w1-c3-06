import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { ZodError, z } from 'zod'
import { formatZodError } from '../src/app.js'
import {
  createGameResponseSchema,
  deviceLeaderboardResponseSchema,
  errorResponseSchema,
  gameDetailResponseSchema,
  performanceResponseSchema,
  publicLeaderboardResponseSchema,
} from '../src/contracts.js'
import { MockScorer } from '../src/scoring/mock-scorer.js'
import {
  authHeaders,
  buildMultipartPayload,
  createTestApp,
  makeCreateGameBody,
  makeWebmPayload,
  registerDevice,
  type TestAppContext,
} from './helpers/api.js'
import { createTestDatabase, type TestDatabase } from './helpers/pg.js'

describe('API JSON body limit and bounded validation error messages', () => {
  let db: TestDatabase
  let ctx: TestAppContext | null = null

  beforeAll(async () => {
    db = await createTestDatabase()
  })

  afterEach(async () => {
    if (ctx) {
      await ctx.close()
      ctx = null
    }
  })

  afterAll(async () => {
    await db.close()
  })

  it('rejects JSON request bodies larger than 16KB with 413 PAYLOAD_TOO_LARGE', async () => {
    ctx = await createTestApp({ pool: db.pool, databaseUrl: db.databaseUrl })
    const token = await registerDevice(ctx)

    const oversizedBody = makeCreateGameBody(3, {
      line: 'a'.repeat(17 * 1024),
    })

    const res = await ctx.request({
      method: 'POST',
      url: '/api/games',
      headers: authHeaders(token),
      payload: oversizedBody,
    })

    expect(res.statusCode).toBe(413)
    const parsed = errorResponseSchema.parse(res.json())
    expect(parsed.error.code).toBe('PAYLOAD_TOO_LARGE')
    expect(parsed.error.message.length).toBeGreaterThan(0)
  })

  it('still accepts multipart video uploads larger than 16KB (e.g. 128KB) with 202', async () => {
    ctx = await createTestApp({ pool: db.pool, databaseUrl: db.databaseUrl })
    const token = await registerDevice(ctx)
    const gameBody = makeCreateGameBody(3)

    const createRes = await ctx.request({
      method: 'POST',
      url: '/api/games',
      headers: authHeaders(token),
      payload: gameBody,
    })
    expect(createRes.statusCode).toBe(201)

    const mp = buildMultipartPayload([
      {
        name: 'video',
        filename: 'large.webm',
        contentType: 'video/webm',
        content: makeWebmPayload(128 * 1024),
      },
    ])

    const uploadRes = await ctx.request({
      method: 'PUT',
      url: `/api/games/${gameBody.id}/players/${gameBody.players[0]!.id}/rounds/1`,
      headers: { ...authHeaders(token), 'content-type': mp.contentType },
      payload: mp.body,
    })

    expect(uploadRes.statusCode).toBe(202)
    const perf = performanceResponseSchema.parse(uploadRes.json())
    expect(perf.hasVideo).toBe(true)

    await ctx.scoringQueue.waitForIdle()
  })

  it('bounds validation error responses to at most 5 issues, <= 500 chars, without echoing huge inputs', async () => {
    ctx = await createTestApp({ pool: db.pool, databaseUrl: db.databaseUrl })
    const token = await registerDevice(ctx)

    const sentinelValue = `SECRET_BIG_INPUT_${'Z'.repeat(8000)}`
    const invalidPayload = {
      id: 'not-a-uuid',
      line: sentinelValue,
      emotions: ['', '', '', ''],
      players: [
        { id: 'bad-1', name: '' },
        { id: 'bad-2', name: '' },
        { id: 'bad-3', name: '' },
      ],
      consentVersion: '',
    }

    const res = await ctx.request({
      method: 'POST',
      url: '/api/games',
      headers: authHeaders(token),
      payload: invalidPayload,
    })

    expect(res.statusCode).toBe(400)
    const parsed = errorResponseSchema.parse(res.json())
    expect(parsed.error.code).toBe('VALIDATION_ERROR')
    expect(parsed.error.message.length).toBeLessThanOrEqual(500)
    expect(Array.from(parsed.error.message).length).toBeLessThanOrEqual(500)
    expect(parsed.error.message).not.toContain('SECRET_BIG_INPUT_')

    const segments = parsed.error.message.split('; ')
    expect(segments).toHaveLength(6)
    expect(segments[5]).toMatch(/^and \d+ more issue\(s\)$/)
  })

  it('truncates very long Zod error messages to at most 500 code points with ellipsis', () => {
    const longKey = '🎭'.repeat(120)
    const schema = z.strictObject({
      id: z.uuid(),
    })
    const strictResult = schema.safeParse({
      id: randomUUID(),
      [longKey]: 'value',
    })
    expect(strictResult.success).toBe(false)
    if (!strictResult.success) {
      const msg = formatZodError(strictResult.error)
      expect(msg).not.toContain('🎭')
      expect(Array.from(msg).length).toBeLessThanOrEqual(500)
    }

    const syntheticError = new ZodError(
      Array.from({ length: 8 }, (_, idx) => ({
        code: 'custom' as const,
        path: [`field_${idx}_${'🎭'.repeat(30)}`],
        message: 'x'.repeat(120),
      })),
    )
    const formatted = formatZodError(syntheticError)
    const codePoints = Array.from(formatted)
    expect(codePoints.length).toBeLessThanOrEqual(500)
    expect(formatted.endsWith('...')).toBe(true)
    expect(formatted).not.toContain('field_5_')
  })

  it('persists and serves max code-point non-BMP emoji fields across games, scoring, and leaderboards', async () => {
    const emoji35 = '🎭'.repeat(35)
    const emoji40 = '🎭'.repeat(40)
    const maxName = '😀'.repeat(16)
    const maxLine = '🎬'.repeat(200)
    const maxEmotions: [string, string, string, string] = [
      '😀'.repeat(40),
      '😢'.repeat(40),
      '😡'.repeat(40),
      '😱'.repeat(40),
    ]
    const maxConsentVersion = '📜'.repeat(32)

    let scoreCall = 0
    ctx = await createTestApp({
      pool: db.pool,
      databaseUrl: db.databaseUrl,
      publicLeaderboardIncludeMock: true,
      scorer: new MockScorer({
        handler: async () => {
          scoreCall += 1
          return {
            face: 9,
            voice: 9,
            acting: 9,
            comment: scoreCall === 1 ? emoji35 : emoji40,
            model: 'mock-v1',
            promptVersion: 'v1',
          }
        },
      }),
    })

    const token = await registerDevice(ctx)
    const gameBody = makeCreateGameBody(3, {
      line: maxLine,
      emotions: maxEmotions,
      players: [
        { id: randomUUID(), name: maxName },
        { id: randomUUID(), name: '정우' },
        { id: randomUUID(), name: '민수' },
      ],
      consentVersion: maxConsentVersion,
    })

    const createRes = await ctx.request({
      method: 'POST',
      url: '/api/games',
      headers: authHeaders(token),
      payload: gameBody,
    })
    expect(createRes.statusCode).toBe(201)
    const created = createGameResponseSchema.parse(createRes.json())
    expect(created.line).toBe(maxLine)
    expect(created.emotions).toEqual(maxEmotions)
    expect(created.consentVersion).toBe(maxConsentVersion)
    expect(created.players[0]?.name).toBe(maxName)

    const initialDetailRes = await ctx.request({
      method: 'GET',
      url: `/api/games/${gameBody.id}`,
      headers: authHeaders(token),
    })
    expect(initialDetailRes.statusCode).toBe(200)
    gameDetailResponseSchema.parse(initialDetailRes.json())

    const [p0, p1, p2] = gameBody.players
    for (const round of [1, 2]) {
      const mp = buildMultipartPayload([
        { name: 'video', filename: 'clip.webm', contentType: 'video/webm', content: makeWebmPayload() },
      ])
      const uploadRes = await ctx.request({
        method: 'PUT',
        url: `/api/games/${gameBody.id}/players/${p0!.id}/rounds/${round}`,
        headers: { ...authHeaders(token), 'content-type': mp.contentType },
        payload: mp.body,
      })
      expect(uploadRes.statusCode).toBe(202)
    }

    for (const round of [3, 4]) {
      const res = await ctx.request({
        method: 'PUT',
        url: `/api/games/${gameBody.id}/players/${p0!.id}/rounds/${round}/missing`,
        headers: authHeaders(token),
      })
      expect(res.statusCode).toBe(200)
    }

    for (const player of [p1!, p2!]) {
      for (let round = 1; round <= 4; round++) {
        const res = await ctx.request({
          method: 'PUT',
          url: `/api/games/${gameBody.id}/players/${player.id}/rounds/${round}/missing`,
          headers: authHeaders(token),
        })
        expect(res.statusCode).toBe(200)
      }
    }

    await ctx.scoringQueue.waitForIdle()

    const detailRes = await ctx.request({
      method: 'GET',
      url: `/api/games/${gameBody.id}`,
      headers: authHeaders(token),
    })
    expect(detailRes.statusCode).toBe(200)
    const detail = gameDetailResponseSchema.parse(detailRes.json())
    expect(detail.status).toBe('completed')
    const p0Perfs = detail.players[0]!.performances
    expect(p0Perfs[0]?.comment).toBe(emoji35)
    expect(p0Perfs[1]?.comment).toBe(emoji35)

    const deviceLbRes = await ctx.request({
      method: 'GET',
      url: '/api/leaderboard?scope=device',
      headers: authHeaders(token),
    })
    expect(deviceLbRes.statusCode).toBe(200)
    const deviceLb = deviceLeaderboardResponseSchema.parse(deviceLbRes.json())
    const deviceTop = deviceLb.items.find((item) => item.playerId === p0!.id)
    expect(deviceTop).toMatchObject({
      name: maxName,
      line: maxLine,
      bestEmotion: maxEmotions[0],
    })

    const publicLbRes = await ctx.request({
      method: 'GET',
      url: '/api/leaderboard?scope=all',
    })
    expect(publicLbRes.statusCode).toBe(200)
    const publicLb = publicLeaderboardResponseSchema.parse(publicLbRes.json())
    expect(
      publicLb.items.some((item) => item.name === maxName && item.line === maxLine),
    ).toBe(true)
  })

  it('rejects emoji strings exceeding PostgreSQL char_length limits with 400 VALIDATION_ERROR', async () => {
    ctx = await createTestApp({ pool: db.pool, databaseUrl: db.databaseUrl })
    const token = await registerDevice(ctx)

    const overLimitCases = [
      makeCreateGameBody(3, {
        players: [
          { id: randomUUID(), name: '😀'.repeat(17) },
          { id: randomUUID(), name: '정우' },
          { id: randomUUID(), name: '민수' },
        ],
      }),
      makeCreateGameBody(3, { line: '🎬'.repeat(201) }),
      makeCreateGameBody(3, { emotions: ['😡'.repeat(41), '기쁨', '슬픔', '놀람'] }),
      makeCreateGameBody(3, { consentVersion: '📜'.repeat(33) }),
    ]

    for (const payload of overLimitCases) {
      const res = await ctx.request({
        method: 'POST',
        url: '/api/games',
        headers: authHeaders(token),
        payload,
      })
      expect(res.statusCode).toBe(400)
      expect(errorResponseSchema.parse(res.json()).error.code).toBe('VALIDATION_ERROR')
    }
  })
})
