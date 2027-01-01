import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { ZodError, z } from 'zod'
import { formatZodError } from '../src/app.js'
import { errorResponseSchema, performanceResponseSchema } from '../src/contracts.js'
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
})
