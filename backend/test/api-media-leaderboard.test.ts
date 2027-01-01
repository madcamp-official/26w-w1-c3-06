import { randomUUID } from 'node:crypto'
import http from 'node:http'
import { Writable } from 'node:stream'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import {
  deviceLeaderboardResponseSchema,
  errorResponseSchema,
  performanceResponseSchema,
  publicLeaderboardResponseSchema,
  signedMediaUrlResponseSchema,
} from '../src/contracts.js'
import { MEDIA_URL_TTL_SECONDS } from '../src/media/signing.js'
import { MockScorer } from '../src/scoring/mock-scorer.js'
import {
  authHeaders,
  buildMultipartPayload,
  createTestApp,
  makeCreateGameBody,
  makeJpegPayload,
  makeWebmPayload,
  registerDevice,
  type TestAppContext,
} from './helpers/api.js'
import { createTestDatabase, type TestDatabase } from './helpers/pg.js'

describe('API signed media, leaderboards, quotas, rate limits, and log redaction', () => {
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

  it('streams signed video and thumbnail URLs with Range support and rejects tampered or expired URLs', async () => {
    let fakeNowMs = Date.UTC(2026, 0, 1, 12, 0, 0)
    ctx = await createTestApp({
      pool: db.pool,
      databaseUrl: db.databaseUrl,
      now: () => fakeNowMs,
    })

    const token = await registerDevice(ctx)
    const body = makeCreateGameBody(3)
    expect(
      (
        await ctx.request({
          method: 'POST',
          url: '/api/games',
          headers: authHeaders(token),
          payload: body,
        })
      ).statusCode,
    ).toBe(201)

    const videoBytes = makeWebmPayload(256)
    const thumbBytes = makeJpegPayload(128)
    const mp = buildMultipartPayload([
      { name: 'video', filename: 'clip.webm', contentType: 'video/webm', content: videoBytes },
      { name: 'thumbnail', filename: 'thumb.jpg', contentType: 'image/jpeg', content: thumbBytes },
    ])
    const uploadRes = await ctx.request({
      method: 'PUT',
      url: `/api/games/${body.id}/players/${body.players[0]!.id}/rounds/1`,
      headers: { ...authHeaders(token), 'content-type': mp.contentType },
      payload: mp.body,
    })
    expect(uploadRes.statusCode).toBe(202)
    const perf = performanceResponseSchema.parse(uploadRes.json())
    await ctx.scoringQueue.waitForIdle()

    const signVideoRes = await ctx.request({
      method: 'GET',
      url: `/api/performances/${perf.id}/video`,
      headers: authHeaders(token),
    })
    expect(signVideoRes.statusCode).toBe(200)
    const signedVideo = signedMediaUrlResponseSchema.parse(signVideoRes.json())

    const signThumbRes = await ctx.request({
      method: 'GET',
      url: `/api/performances/${perf.id}/thumbnail`,
      headers: authHeaders(token),
    })
    expect(signThumbRes.statusCode).toBe(200)
    const signedThumb = signedMediaUrlResponseSchema.parse(signThumbRes.json())

    const videoRes = await ctx.request({
      method: 'GET',
      url: signedVideo.url,
    })
    expect(videoRes.statusCode).toBe(200)
    expect(videoRes.headers['cache-control']).toBe('private')
    expect(videoRes.headers['x-content-type-options']).toBe('nosniff')
    expect(videoRes.headers['accept-ranges']).toBe('bytes')
    expect(videoRes.headers['content-type']).toBe('video/webm')
    expect(videoRes.rawPayload.equals(videoBytes)).toBe(true)

    const thumbRes = await ctx.request({
      method: 'GET',
      url: signedThumb.url,
    })
    expect(thumbRes.statusCode).toBe(200)
    expect(thumbRes.headers['cache-control']).toBe('private')
    expect(thumbRes.headers['x-content-type-options']).toBe('nosniff')
    expect(thumbRes.headers['content-type']).toBe('image/jpeg')
    expect(thumbRes.rawPayload.equals(thumbBytes)).toBe(true)

    const partialRes = await ctx.request({
      method: 'GET',
      url: signedVideo.url,
      headers: { range: 'bytes=0-15' },
    })
    expect(partialRes.statusCode).toBe(206)
    expect(partialRes.headers['content-range']).toBe(`bytes 0-15/${videoBytes.length}`)
    expect(partialRes.headers['content-length']).toBe('16')
    expect(partialRes.rawPayload.equals(videoBytes.subarray(0, 16))).toBe(true)

    const invalidRangeRes = await ctx.request({
      method: 'GET',
      url: signedVideo.url,
      headers: { range: 'bytes=999999-' },
    })
    expect(invalidRangeRes.statusCode).toBe(416)
    expect(invalidRangeRes.headers['content-range']).toBe(`bytes */${videoBytes.length}`)
    expect(errorResponseSchema.parse(invalidRangeRes.json()).error.code).toBe(
      'RANGE_NOT_SATISFIABLE',
    )

    const tamperedUrl = signedVideo.url.replace(/sig=[^&]+/, 'sig=tampered-signature')
    const tamperedRes = await ctx.request({ method: 'GET', url: tamperedUrl })
    expect(tamperedRes.statusCode).toBe(403)
    expect(errorResponseSchema.parse(tamperedRes.json()).error.code).toBe('FORBIDDEN')

    fakeNowMs += (MEDIA_URL_TTL_SECONDS + 5) * 1000
    const expiredRes = await ctx.request({ method: 'GET', url: signedVideo.url })
    expect(expiredRes.statusCode).toBe(403)
    expect(errorResponseSchema.parse(expiredRes.json()).error.code).toBe('FORBIDDEN')
  })

  it('serves device and public leaderboards with strict 5-key projection, tie rules, and mock filtering', async () => {
    const isolatedDb = await createTestDatabase()
    try {
      ctx = await createTestApp({
        pool: isolatedDb.pool,
        databaseUrl: isolatedDb.databaseUrl,
        publicLeaderboardIncludeMock: false,
      })

      const tokenA = await registerDevice(ctx)
      const tokenB = await registerDevice(ctx)

      const devARes = await isolatedDb.pool.query<{ id: string }>(
        'SELECT id FROM devices ORDER BY created_at ASC LIMIT 1',
      )
      const devBRes = await isolatedDb.pool.query<{ id: string }>(
        'SELECT id FROM devices ORDER BY created_at ASC OFFSET 1 LIMIT 1',
      )
      const deviceAId = devARes.rows[0]!.id
      const deviceBId = devBRes.rows[0]!.id

      const game1Id = randomUUID()
      const g1Players = [randomUUID(), randomUUID(), randomUUID()]
      await isolatedDb.pool.query(
        `INSERT INTO games (id, device_id, line, emotions, player_count, status, scorer, consent_version, completed_at)
         VALUES ($1, $2, '첫 번째 대사', $3, 3, 'completed', 'mock', 'v1', '2026-01-01T10:00:00Z')`,
        [game1Id, deviceAId, ['분노', '기쁨', '슬픔', '놀람']],
      )
      const g1Data = [
        { id: g1Players[0]!, pos: 0, name: '민수', total: 320, rank: 1, scores: [70, 90, 80, 80] },
        { id: g1Players[1]!, pos: 1, name: '영희', total: 320, rank: 1, scores: [80, 80, 80, 80] },
        { id: g1Players[2]!, pos: 2, name: '철수', total: 200, rank: 3, scores: [50, 50, 50, 50] },
      ]
      let expectedBestPerfId = ''
      for (const p of g1Data) {
        await isolatedDb.pool.query(
          `INSERT INTO players (id, game_id, position, name, total_score, final_rank)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [p.id, game1Id, p.pos, p.name, p.total, p.rank],
        )
        for (let round = 1; round <= 4; round++) {
          const perfId = randomUUID()
          if (p.id === g1Players[0] && round === 2) {
            expectedBestPerfId = perfId
          }
          const score = p.scores[round - 1]!
          const face = Math.min(50, score)
          const rem = score - face
          const voice = Math.min(30, rem)
          const acting = rem - voice
          await isolatedDb.pool.query(
            `INSERT INTO performances (
               id, player_id, round_no, status, face_score, voice_score, acting_score,
               comment, video_path, video_mime, model, prompt_version, scoring_duration_ms, scored_at
             )
             VALUES ($1, $2, $3, 'scored', $4, $5, $6, '좋아요', $7, 'video/webm', 'mock-v1', 'v1', 5, now())`,
            [perfId, p.id, round, face, voice, acting, `games/${game1Id}/${perfId}.webm`],
          )
        }
      }

      const game2Id = randomUUID()
      const game3Id = randomUUID()
      await isolatedDb.pool.query(
        `INSERT INTO games (id, device_id, line, emotions, player_count, status, scorer, consent_version, completed_at)
         VALUES
           ($1, $3, '제미나이 먼저', $4, 3, 'completed', 'gemini', 'v1', '2026-01-01T09:00:00Z'),
           ($2, $3, '제미나이 나중', $4, 3, 'completed', 'gemini', 'v1', '2026-01-01T11:00:00Z')`,
        [game2Id, game3Id, deviceBId, ['분노', '기쁨', '슬픔', '놀람']],
      )
      await isolatedDb.pool.query(
        `INSERT INTO players (id, game_id, position, name, total_score, final_rank)
         VALUES
           ($1, $7, 0, '선발주자', 320, 1),
           ($2, $7, 1, '이등', 250, 2),
           ($3, $7, 2, '삼등', 150, 3),
           ($4, $8, 0, '후발동점', 320, 1),
           ($5, $8, 1, '사등', 140, 2),
           ($6, $8, 2, '오등', 120, 3)`,
        [
          randomUUID(),
          randomUUID(),
          randomUUID(),
          randomUUID(),
          randomUUID(),
          randomUUID(),
          game2Id,
          game3Id,
        ],
      )

      const unauthDeviceLb = await ctx.request({
        method: 'GET',
        url: '/api/leaderboard?scope=device',
      })
      expect(unauthDeviceLb.statusCode).toBe(401)

      const deviceLbRes = await ctx.request({
        method: 'GET',
        url: '/api/leaderboard?scope=device',
        headers: authHeaders(tokenA),
      })
      expect(deviceLbRes.statusCode).toBe(200)
      const deviceLb = deviceLeaderboardResponseSchema.parse(deviceLbRes.json())
      expect(deviceLb.items.map((i) => ({ name: i.name, rank: i.rank, total: i.totalScore }))).toEqual([
        { name: '민수', rank: 1, total: 320 },
        { name: '영희', rank: 1, total: 320 },
        { name: '철수', rank: 3, total: 200 },
      ])
      expect(deviceLb.items[0]!.gameId).toBe(game1Id)
      expect(deviceLb.items[0]!.playerId).toBe(g1Players[0])
      expect(deviceLb.items[0]!.bestPerformanceId).toBe(expectedBestPerfId)
      expect(deviceLb.items[0]!.bestEmotion).toBe('기쁨')

      const publicLbRes = await ctx.request({
        method: 'GET',
        url: '/api/leaderboard?scope=all',
      })
      expect(publicLbRes.statusCode).toBe(200)
      const rawPublicJson = publicLbRes.json() as { scope: string; items: Array<Record<string, unknown>> }
      const publicLb = publicLeaderboardResponseSchema.parse(rawPublicJson)

      for (const rawItem of rawPublicJson.items) {
        expect(Object.keys(rawItem).sort()).toEqual([
          'completedAt',
          'line',
          'name',
          'rank',
          'totalScore',
        ])
      }
      expect(publicLb.items.map((i) => ({ name: i.name, rank: i.rank, total: i.totalScore }))).toEqual([
        { name: '선발주자', rank: 1, total: 320 },
        { name: '후발동점', rank: 1, total: 320 },
        { name: '이등', rank: 3, total: 250 },
        { name: '삼등', rank: 4, total: 150 },
        { name: '사등', rank: 5, total: 140 },
        { name: '오등', rank: 6, total: 120 },
      ])

      await ctx.close()
      ctx = await createTestApp({
        pool: isolatedDb.pool,
        databaseUrl: isolatedDb.databaseUrl,
        publicLeaderboardIncludeMock: true,
      })

      const publicWithMockRes = await ctx.request({
        method: 'GET',
        url: '/api/leaderboard?scope=all',
      })
      expect(publicWithMockRes.statusCode).toBe(200)
      const publicWithMock = publicLeaderboardResponseSchema.parse(publicWithMockRes.json())
      const topFour = publicWithMock.items.slice(0, 4)
      expect(topFour.map((i) => ({ name: i.name, rank: i.rank }))).toEqual([
        { name: '선발주자', rank: 1 },
        { name: '민수', rank: 1 },
        { name: '영희', rank: 1 },
        { name: '후발동점', rank: 1 },
      ])
      expect(publicWithMock.items[4]!.rank).toBe(5)
      expect(tokenB.length).toBeGreaterThan(0)
    } finally {
      if (ctx) {
        await ctx.close()
        ctx = null
      }
      await isolatedDb.close()
    }
  })

  it('enforces daily scoring quota before reading upload body and applies IP/device rate limits', async () => {
    const isolatedDb = await createTestDatabase()
    try {
      ctx = await createTestApp({
        pool: isolatedDb.pool,
        databaseUrl: isolatedDb.databaseUrl,
        dailyScoringLimit: 1,
        rateLimits: {
          'devices:ip': { max: 2, windowMs: 60_000 },
          'games:ip': { max: 3, windowMs: 60_000 },
          'games:device': { max: 2, windowMs: 60_000 },
          'uploads:ip': { max: 20, windowMs: 60_000 },
          'uploads:device': { max: 20, windowMs: 60_000 },
        },
        scorer: new MockScorer({ minDelayMs: 0, maxDelayMs: 0 }),
      })

      const token1 = await registerDevice(ctx)
      const token2 = await registerDevice(ctx)
      const deviceBurstRes = await ctx.request({ method: 'POST', url: '/api/devices' })
      expect(deviceBurstRes.statusCode).toBe(429)
      expect(Number(deviceBurstRes.headers['retry-after'])).toBeGreaterThanOrEqual(1)
      expect(errorResponseSchema.parse(deviceBurstRes.json()).error.code).toBe('RATE_LIMITED')

      const game1 = makeCreateGameBody(3)
      const game2 = makeCreateGameBody(3)
      const game3 = makeCreateGameBody(3)
      expect(
        (
          await ctx.request({
            method: 'POST',
            url: '/api/games',
            headers: authHeaders(token1),
            payload: game1,
          })
        ).statusCode,
      ).toBe(201)
      expect(
        (
          await ctx.request({
            method: 'POST',
            url: '/api/games',
            headers: authHeaders(token1),
            payload: game2,
          })
        ).statusCode,
      ).toBe(201)
      const gameDeviceLimitRes = await ctx.request({
        method: 'POST',
        url: '/api/games',
        headers: authHeaders(token1),
        payload: game3,
      })
      expect(gameDeviceLimitRes.statusCode).toBe(429)
      expect(errorResponseSchema.parse(gameDeviceLimitRes.json()).error.code).toBe('RATE_LIMITED')

      for (let i = 0; i < 10; i++) {
        const getRes = await ctx.request({
          method: 'GET',
          url: `/api/games/${game1.id}`,
          headers: authHeaders(token1),
        })
        expect(getRes.statusCode).toBe(200)
      }

      const mp = buildMultipartPayload([
        { name: 'video', filename: 'v.webm', contentType: 'video/webm', content: makeWebmPayload() },
      ])
      const upload1 = await ctx.request({
        method: 'PUT',
        url: `/api/games/${game1.id}/players/${game1.players[0]!.id}/rounds/1`,
        headers: { ...authHeaders(token1), 'content-type': mp.contentType },
        payload: mp.body,
      })
      expect(upload1.statusCode).toBe(202)
      await ctx.scoringQueue.waitForIdle()

      const quotaBlockedRes = await new Promise<{ statusCode: number; body: string }>(
        (resolve, reject) => {
          const target = new URL(
            `/api/games/${game1.id}/players/${game1.players[0]!.id}/rounds/2`,
            ctx!.baseUrl,
          )
          const req = http.request(
            target,
            {
              method: 'PUT',
              headers: {
                ...authHeaders(token1),
                'content-type': 'multipart/form-data; boundary=----NeverSentBoundary',
                'transfer-encoding': 'chunked',
              },
            },
            (res) => {
              const chunks: Buffer[] = []
              res.on('data', (c: Buffer) => chunks.push(c))
              res.on('end', () => {
                req.destroy()
                resolve({
                  statusCode: res.statusCode ?? 0,
                  body: Buffer.concat(chunks).toString('utf8'),
                })
              })
            },
          )
          req.on('error', (err) => {
            const code = (err as NodeJS.ErrnoException).code
            if (code !== 'ECONNRESET' && code !== 'EPIPE') {
              reject(err)
            }
          })
          req.flushHeaders()
        },
      )
      expect(quotaBlockedRes.statusCode).toBe(429)
      expect(errorResponseSchema.parse(JSON.parse(quotaBlockedRes.body)).error.code).toBe(
        'QUOTA_EXCEEDED',
      )

      const uploadLimitCtx = await createTestApp({
        pool: isolatedDb.pool,
        databaseUrl: isolatedDb.databaseUrl,
        dailyScoringLimit: 100,
        rateLimits: {
          'uploads:ip': { max: 10, windowMs: 60_000 },
          'uploads:device': { max: 2, windowMs: 60_000 },
        },
      })
      try {
        for (const round of [2, 3]) {
          const res = await uploadLimitCtx.request({
            method: 'PUT',
            url: `/api/games/${game1.id}/players/${game1.players[0]!.id}/rounds/${round}/missing`,
            headers: authHeaders(token1),
          })
          expect(res.statusCode).toBe(200)
        }
        const uploadBurstRes = await uploadLimitCtx.request({
          method: 'PUT',
          url: `/api/games/${game1.id}/players/${game1.players[0]!.id}/rounds/4/missing`,
          headers: authHeaders(token1),
        })
        expect(uploadBurstRes.statusCode).toBe(429)
        expect(Number(uploadBurstRes.headers['retry-after'])).toBeGreaterThanOrEqual(1)
        expect(errorResponseSchema.parse(uploadBurstRes.json()).error.code).toBe('RATE_LIMITED')
      } finally {
        await uploadLimitCtx.close()
      }

      expect(token2.length).toBeGreaterThan(0)
    } finally {
      if (ctx) {
        await ctx.close()
        ctx = null
      }
      await isolatedDb.close()
    }
  })

  it('redacts Bearer tokens and signed URL signatures from all log output', async () => {
    const logLines: string[] = []
    const logStream = new Writable({
      write(chunk, _encoding, callback) {
        logLines.push(chunk.toString('utf8'))
        callback()
      },
    })

    ctx = await createTestApp({
      pool: db.pool,
      databaseUrl: db.databaseUrl,
      logger: {
        level: 'info',
        stream: logStream,
      },
    })

    const token = await registerDevice(ctx)
    const body = makeCreateGameBody(3)
    expect(
      (
        await ctx.request({
          method: 'POST',
          url: '/api/games',
          headers: authHeaders(token),
          payload: body,
        })
      ).statusCode,
    ).toBe(201)

    const mp = buildMultipartPayload([
      { name: 'video', filename: 'clip.webm', contentType: 'video/webm', content: makeWebmPayload() },
    ])
    const uploadRes = await ctx.request({
      method: 'PUT',
      url: `/api/games/${body.id}/players/${body.players[0]!.id}/rounds/1`,
      headers: { ...authHeaders(token), 'content-type': mp.contentType },
      payload: mp.body,
    })
    const perf = performanceResponseSchema.parse(uploadRes.json())
    await ctx.scoringQueue.waitForIdle()

    const signRes = await ctx.request({
      method: 'GET',
      url: `/api/performances/${perf.id}/video`,
      headers: authHeaders(token),
    })
    const signed = signedMediaUrlResponseSchema.parse(signRes.json())
    const sigValue = new URL(`http://localhost${signed.url}`).searchParams.get('sig')!
    expect(sigValue.length).toBeGreaterThan(10)

    const mediaRes = await ctx.request({
      method: 'GET',
      url: signed.url,
    })
    expect(mediaRes.statusCode).toBe(200)

    ctx.app.log.info(
      {
        token,
        sig: sigValue,
        nested: { token, sig: sigValue, signature: sigValue },
      },
      'diagnostic redaction check',
    )

    const allLogs = logLines.join('')
    expect(allLogs.length).toBeGreaterThan(0)
    expect(allLogs).toContain('sig=[REDACTED]')
    expect(allLogs).toContain('[REDACTED]')
    expect(allLogs).not.toContain(token)
    expect(allLogs).not.toContain(sigValue)
  })
})
