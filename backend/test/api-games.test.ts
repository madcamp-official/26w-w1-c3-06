import { randomUUID } from 'node:crypto'
import { access, readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import {
  createGameResponseSchema,
  deviceLeaderboardResponseSchema,
  errorResponseSchema,
  FAILED_RECORDING_COMMENT,
  gameDetailResponseSchema,
  healthResponseSchema,
  performanceResponseSchema,
  publicLeaderboardResponseSchema,
} from '../src/contracts.js'
import { MAX_THUMBNAIL_BYTES, MAX_VIDEO_BYTES } from '../src/media/validation.js'
import { MockScorer } from '../src/scoring/mock-scorer.js'
import type { RawScoreResult, ScorerInput } from '../src/scoring/scorer.js'
import {
  authHeaders,
  buildMultipartPayload,
  createTestApp,
  listTempFiles,
  makeCreateGameBody,
  makeJpegPayload,
  makeMp4Payload,
  makePngPayload,
  makeWebmPayload,
  makeWebpPayload,
  registerDevice,
  type TestAppContext,
} from './helpers/api.js'
import { createTestDatabase, type TestDatabase } from './helpers/pg.js'

function deterministicScorer(
  scoreFn: (input: ScorerInput) => Pick<RawScoreResult, 'face' | 'voice' | 'acting'>,
): MockScorer {
  return new MockScorer({
    handler: async (input) => {
      const scores = scoreFn(input)
      return {
        ...scores,
        comment: `${input.emotion} 연기가 인상적이었어요.`,
        model: 'mock-v1',
        promptVersion: 'v1',
      }
    },
  })
}

describe('API games, uploads, idempotency, and validation', () => {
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

  it('serves GET /api/health and returns unified 404 JSON for unknown routes', async () => {
    ctx = await createTestApp({ pool: db.pool, databaseUrl: db.databaseUrl })

    const healthRes = await ctx.request({ method: 'GET', url: '/api/health' })
    expect(healthRes.statusCode).toBe(200)
    expect(healthResponseSchema.parse(healthRes.json())).toEqual({ status: 'ok', db: 'ok' })

    const notFoundRes = await ctx.request({ method: 'GET', url: '/api/does-not-exist' })
    expect(notFoundRes.statusCode).toBe(404)
    expect(errorResponseSchema.parse(notFoundRes.json()).error.code).toBe('NOT_FOUND')
  })

  it('rejects 1 or 5 players and supports full 2-player lifecycle (8 scorings, ties 1,1, leaderboard, delete)', async () => {
    const isolatedDb = await createTestDatabase()
    const taggedWebm = (scoreLevel: number): Buffer =>
      Buffer.concat([makeWebmPayload(16), Buffer.from([scoreLevel])])

    try {
      ctx = await createTestApp({
        pool: isolatedDb.pool,
        databaseUrl: isolatedDb.databaseUrl,
        publicLeaderboardIncludeMock: true,
        scorer: new MockScorer({
          handler: async (input) => {
            const bytes = await readFile(input.videoPath)
            const level = bytes[bytes.length - 1] ?? 5
            return {
              face: level,
              voice: level,
              acting: level,
              comment: `${input.emotion} 연기가 좋았어요.`,
              model: 'mock-v1',
              promptVersion: 'v1',
            }
          },
        }),
      })

      const token = await registerDevice(ctx)

      const onePlayerRes = await ctx.request({
        method: 'POST',
        url: '/api/games',
        headers: authHeaders(token),
        payload: {
          ...makeCreateGameBody(2),
          players: [{ id: randomUUID(), name: '혼자' }],
        },
      })
      expect(onePlayerRes.statusCode).toBe(400)
      expect(errorResponseSchema.parse(onePlayerRes.json()).error.code).toBe('VALIDATION_ERROR')

      const fivePlayersRes = await ctx.request({
        method: 'POST',
        url: '/api/games',
        headers: authHeaders(token),
        payload: {
          ...makeCreateGameBody(4),
          players: Array.from({ length: 5 }, (_, idx) => ({
            id: randomUUID(),
            name: `배우${idx + 1}`,
          })),
        },
      })
      expect(fivePlayersRes.statusCode).toBe(400)
      expect(errorResponseSchema.parse(fivePlayersRes.json()).error.code).toBe('VALIDATION_ERROR')

      const distinctGame = makeCreateGameBody(2, {
        players: [
          { id: randomUUID(), name: '수빈' },
          { id: randomUUID(), name: '정우' },
        ],
      })
      const createDistinctRes = await ctx.request({
        method: 'POST',
        url: '/api/games',
        headers: authHeaders(token),
        payload: distinctGame,
      })
      expect(createDistinctRes.statusCode).toBe(201)
      const createdDistinct = createGameResponseSchema.parse(createDistinctRes.json())
      expect(createdDistinct.status).toBe('playing')
      expect(createdDistinct.players.map((p) => p.position)).toEqual([0, 1])

      const [p0, p1] = distinctGame.players
      for (let round = 1; round <= 4; round++) {
        const mp = buildMultipartPayload([
          {
            name: 'video',
            filename: 'v.webm',
            contentType: 'video/webm',
            content: taggedWebm(9),
          },
        ])
        const res = await ctx.request({
          method: 'PUT',
          url: `/api/games/${distinctGame.id}/players/${p0!.id}/rounds/${round}`,
          headers: { ...authHeaders(token), 'content-type': mp.contentType },
          payload: mp.body,
        })
        expect(res.statusCode).toBe(202)
      }

      for (let round = 1; round <= 3; round++) {
        const mp = buildMultipartPayload([
          {
            name: 'video',
            filename: 'v.webm',
            contentType: 'video/webm',
            content: taggedWebm(6),
          },
        ])
        const res = await ctx.request({
          method: 'PUT',
          url: `/api/games/${distinctGame.id}/players/${p1!.id}/rounds/${round}`,
          headers: { ...authHeaders(token), 'content-type': mp.contentType },
          payload: mp.body,
        })
        expect(res.statusCode).toBe(202)
      }

      await ctx.scoringQueue.waitForIdle()

      const partialDetail = gameDetailResponseSchema.parse(
        (
          await ctx.request({
            method: 'GET',
            url: `/api/games/${distinctGame.id}`,
            headers: authHeaders(token),
          })
        ).json(),
      )
      expect(partialDetail.status).toBe('playing')
      expect(partialDetail.completedAt).toBeNull()
      expect(partialDetail.players.every((p) => p.totalScore === null && p.finalRank === null)).toBe(
        true,
      )

      const eighthMp = buildMultipartPayload([
        {
          name: 'video',
          filename: 'v.webm',
          contentType: 'video/webm',
          content: taggedWebm(6),
        },
      ])
      const eighthRes = await ctx.request({
        method: 'PUT',
        url: `/api/games/${distinctGame.id}/players/${p1!.id}/rounds/4`,
        headers: { ...authHeaders(token), 'content-type': eighthMp.contentType },
        payload: eighthMp.body,
      })
      expect(eighthRes.statusCode).toBe(202)

      await ctx.scoringQueue.waitForIdle()

      const completedDistinct = gameDetailResponseSchema.parse(
        (
          await ctx.request({
            method: 'GET',
            url: `/api/games/${distinctGame.id}`,
            headers: authHeaders(token),
          })
        ).json(),
      )
      expect(completedDistinct.status).toBe('completed')
      expect(completedDistinct.completedAt).not.toBeNull()
      expect(completedDistinct.players.every((p) => p.performances.length === 4)).toBe(true)
      expect(
        completedDistinct.players.map((p) => ({
          name: p.name,
          total: p.totalScore,
          rank: p.finalRank,
        })),
      ).toEqual([
        { name: '수빈', total: 360, rank: 1 },
        { name: '정우', total: 240, rank: 2 },
      ])

      const tiedGame = makeCreateGameBody(2, {
        players: [
          { id: randomUUID(), name: '민수' },
          { id: randomUUID(), name: '지영' },
        ],
      })
      const createTiedRes = await ctx.request({
        method: 'POST',
        url: '/api/games',
        headers: authHeaders(token),
        payload: tiedGame,
      })
      expect(createTiedRes.statusCode).toBe(201)

      for (const player of tiedGame.players) {
        for (let round = 1; round <= 4; round++) {
          const mp = buildMultipartPayload([
            {
              name: 'video',
              filename: 'v.webm',
              contentType: 'video/webm',
              content: taggedWebm(8),
            },
          ])
          const res = await ctx.request({
            method: 'PUT',
            url: `/api/games/${tiedGame.id}/players/${player.id}/rounds/${round}`,
            headers: { ...authHeaders(token), 'content-type': mp.contentType },
            payload: mp.body,
          })
          expect(res.statusCode).toBe(202)
        }
      }

      await ctx.scoringQueue.waitForIdle()

      const completedTied = gameDetailResponseSchema.parse(
        (
          await ctx.request({
            method: 'GET',
            url: `/api/games/${tiedGame.id}`,
            headers: authHeaders(token),
          })
        ).json(),
      )
      expect(completedTied.status).toBe('completed')
      expect(
        completedTied.players.map((p) => ({
          name: p.name,
          total: p.totalScore,
          rank: p.finalRank,
        })),
      ).toEqual([
        { name: '민수', total: 320, rank: 1 },
        { name: '지영', total: 320, rank: 1 },
      ])

      const deviceLb = deviceLeaderboardResponseSchema.parse(
        (
          await ctx.request({
            method: 'GET',
            url: '/api/leaderboard?scope=device',
            headers: authHeaders(token),
          })
        ).json(),
      )
      expect(deviceLb.items.map((item) => ({ name: item.name, total: item.totalScore, rank: item.rank }))).toEqual([
        { name: '수빈', total: 360, rank: 1 },
        { name: '민수', total: 320, rank: 2 },
        { name: '지영', total: 320, rank: 2 },
        { name: '정우', total: 240, rank: 4 },
      ])

      const publicLb = publicLeaderboardResponseSchema.parse(
        (
          await ctx.request({
            method: 'GET',
            url: '/api/leaderboard?scope=all',
          })
        ).json(),
      )
      expect(publicLb.items.map((item) => ({ name: item.name, total: item.totalScore, rank: item.rank }))).toEqual([
        { name: '수빈', total: 360, rank: 1 },
        { name: '민수', total: 320, rank: 2 },
        { name: '지영', total: 320, rank: 2 },
        { name: '정우', total: 240, rank: 4 },
      ])

      const deleteDistinctRes = await ctx.request({
        method: 'DELETE',
        url: `/api/games/${distinctGame.id}`,
        headers: authHeaders(token),
      })
      expect(deleteDistinctRes.statusCode).toBe(204)

      const deletedGetRes = await ctx.request({
        method: 'GET',
        url: `/api/games/${distinctGame.id}`,
        headers: authHeaders(token),
      })
      expect(deletedGetRes.statusCode).toBe(404)

      await expect(access(path.join(ctx.mediaDir, 'games', distinctGame.id))).rejects.toMatchObject({
        code: 'ENOENT',
      })

      const deviceLbAfterDelete = deviceLeaderboardResponseSchema.parse(
        (
          await ctx.request({
            method: 'GET',
            url: '/api/leaderboard?scope=device',
            headers: authHeaders(token),
          })
        ).json(),
      )
      expect(
        deviceLbAfterDelete.items.map((item) => ({
          name: item.name,
          total: item.totalScore,
          rank: item.rank,
        })),
      ).toEqual([
        { name: '민수', total: 320, rank: 1 },
        { name: '지영', total: 320, rank: 1 },
      ])
    } finally {
      if (ctx) {
        await ctx.close()
        ctx = null
      }
      await isolatedDb.close()
    }
  })

  it('completes a full 3-player game flow (12 performances including /missing idempotency)', async () => {
    const scoreByEmotion: Record<string, { face: number; voice: number; acting: number }> = {
      분노: { face: 10, voice: 10, acting: 10 },
      기쁨: { face: 8, voice: 8, acting: 8 },
      슬픔: { face: 6, voice: 6, acting: 6 },
      놀람: { face: 4, voice: 4, acting: 4 },
    }
    ctx = await createTestApp({
      pool: db.pool,
      databaseUrl: db.databaseUrl,
      scorer: deterministicScorer((input) => scoreByEmotion[input.emotion]!),
    })

    const token = await registerDevice(ctx)
    const body = makeCreateGameBody(3)
    const createRes = await ctx.request({
      method: 'POST',
      url: '/api/games',
      headers: authHeaders(token),
      payload: body,
    })
    expect(createRes.statusCode).toBe(201)
    const created = createGameResponseSchema.parse(createRes.json())
    expect(created.status).toBe('playing')
    expect(created.players.map((p) => p.position)).toEqual([0, 1, 2])

    const [p0, p1, p2] = body.players
    for (let round = 1; round <= 4; round++) {
      const mp = buildMultipartPayload([
        { name: 'video', filename: 'clip.webm', contentType: 'video/webm', content: makeWebmPayload() },
      ])
      const res0 = await ctx.request({
        method: 'PUT',
        url: `/api/games/${body.id}/players/${p0!.id}/rounds/${round}`,
        headers: { ...authHeaders(token), 'content-type': mp.contentType },
        payload: mp.body,
      })
      expect(res0.statusCode).toBe(202)
      performanceResponseSchema.parse(res0.json())
    }

    for (let round = 1; round <= 3; round++) {
      const mp = buildMultipartPayload([
        { name: 'video', filename: 'clip.mp4', contentType: 'video/mp4', content: makeMp4Payload() },
      ])
      const res1 = await ctx.request({
        method: 'PUT',
        url: `/api/games/${body.id}/players/${p1!.id}/rounds/${round}`,
        headers: { ...authHeaders(token), 'content-type': mp.contentType },
        payload: mp.body,
      })
      expect(res1.statusCode).toBe(202)
    }

    const missingRes1 = await ctx.request({
      method: 'PUT',
      url: `/api/games/${body.id}/players/${p1!.id}/rounds/4/missing`,
      headers: authHeaders(token),
    })
    expect(missingRes1.statusCode).toBe(200)
    const missingPerf = performanceResponseSchema.parse(missingRes1.json())
    expect(missingPerf.status).toBe('scored')
    expect(missingPerf.score).toBe(0)
    expect(missingPerf.comment).toBe(FAILED_RECORDING_COMMENT)
    expect(missingPerf.hasVideo).toBe(false)

    const missingReplay = await ctx.request({
      method: 'PUT',
      url: `/api/games/${body.id}/players/${p1!.id}/rounds/4/missing`,
      headers: authHeaders(token),
    })
    expect(missingReplay.statusCode).toBe(200)
    expect(performanceResponseSchema.parse(missingReplay.json()).id).toBe(missingPerf.id)

    for (let round = 1; round <= 2; round++) {
      const mp = buildMultipartPayload([
        { name: 'video', filename: 'clip.webm', contentType: 'video/webm', content: makeWebmPayload() },
      ])
      const res2 = await ctx.request({
        method: 'PUT',
        url: `/api/games/${body.id}/players/${p2!.id}/rounds/${round}`,
        headers: { ...authHeaders(token), 'content-type': mp.contentType },
        payload: mp.body,
      })
      expect(res2.statusCode).toBe(202)
    }

    for (const round of [3, 4]) {
      const res = await ctx.request({
        method: 'PUT',
        url: `/api/games/${body.id}/players/${p2!.id}/rounds/${round}/missing`,
        headers: authHeaders(token),
      })
      expect(res.statusCode).toBe(200)
    }

    await ctx.scoringQueue.waitForIdle()

    const detailRes = await ctx.request({
      method: 'GET',
      url: `/api/games/${body.id}`,
      headers: authHeaders(token),
    })
    expect(detailRes.statusCode).toBe(200)
    const detail = gameDetailResponseSchema.parse(detailRes.json())
    expect(detail.status).toBe('completed')
    expect(detail.completedAt).not.toBeNull()
    expect(detail.players.map((p) => ({ total: p.totalScore, rank: p.finalRank }))).toEqual([
      { total: 280, rank: 1 },
      { total: 240, rank: 2 },
      { total: 180, rank: 3 },
    ])
    expect(detail.players.every((p) => p.performances.length === 4)).toBe(true)
  })

  it('completes a full 4-player game with video + thumbnail and allows unthrottled polling', async () => {
    ctx = await createTestApp({
      pool: db.pool,
      databaseUrl: db.databaseUrl,
      rateLimits: {
        'devices:ip': { max: 5, windowMs: 60_000 },
        'games:ip': { max: 5, windowMs: 60_000 },
        'games:device': { max: 5, windowMs: 60_000 },
      },
      scorer: deterministicScorer(() => ({ face: 7, voice: 7, acting: 7 })),
    })

    const token = await registerDevice(ctx)
    const body = makeCreateGameBody(4)
    const createRes = await ctx.request({
      method: 'POST',
      url: '/api/games',
      headers: authHeaders(token),
      payload: body,
    })
    expect(createRes.statusCode).toBe(201)

    for (const player of body.players) {
      for (let round = 1; round <= 4; round++) {
        const mp = buildMultipartPayload([
          { name: 'video', filename: 'v.webm', contentType: 'video/webm', content: makeWebmPayload() },
          {
            name: 'thumbnail',
            filename: round % 2 === 0 ? 't.webp' : 't.jpg',
            contentType: round % 2 === 0 ? 'image/webp' : 'image/jpeg',
            content: round % 2 === 0 ? makeWebpPayload() : makeJpegPayload(),
          },
        ])
        const uploadRes = await ctx.request({
          method: 'PUT',
          url: `/api/games/${body.id}/players/${player.id}/rounds/${round}`,
          headers: { ...authHeaders(token), 'content-type': mp.contentType },
          payload: mp.body,
        })
        expect(uploadRes.statusCode).toBe(202)
        const perf = performanceResponseSchema.parse(uploadRes.json())
        expect(perf.hasVideo).toBe(true)
        expect(perf.hasThumbnail).toBe(true)
      }
    }

    await ctx.scoringQueue.waitForIdle()

    for (let i = 0; i < 60; i++) {
      const pollRes = await ctx.request({
        method: 'GET',
        url: `/api/games/${body.id}`,
        headers: authHeaders(token),
      })
      expect(pollRes.statusCode).toBe(200)
      if (i === 59) {
        const detail = gameDetailResponseSchema.parse(pollRes.json())
        expect(detail.status).toBe('completed')
        expect(detail.players).toHaveLength(4)
        expect(detail.players.every((p) => p.totalScore === 280 && p.finalRank === 1)).toBe(true)
      }
    }
  })

  it('produces competition ranks (1, 1, 3 and 1, 1, 3, 4) for tied players', async () => {
    const taggedWebm = (scoreLevel: number): Buffer =>
      Buffer.concat([makeWebmPayload(16), Buffer.from([scoreLevel])])

    ctx = await createTestApp({
      pool: db.pool,
      databaseUrl: db.databaseUrl,
      scorer: new MockScorer({
        handler: async (input) => {
          const bytes = await readFile(input.videoPath)
          const level = bytes[bytes.length - 1] ?? 5
          return {
            face: level,
            voice: level,
            acting: level,
            comment: `${input.emotion} 연기가 좋았어요.`,
            model: 'mock-v1',
            promptVersion: 'v1',
          }
        },
      }),
    })

    const token = await registerDevice(ctx)

    const game3 = makeCreateGameBody(3)
    expect(
      (
        await ctx.request({
          method: 'POST',
          url: '/api/games',
          headers: authHeaders(token),
          payload: game3,
        })
      ).statusCode,
    ).toBe(201)

    const levels3 = [8, 8, 5]
    for (let idx = 0; idx < 3; idx++) {
      const player = game3.players[idx]!
      for (let round = 1; round <= 4; round++) {
        const mp = buildMultipartPayload([
          {
            name: 'video',
            filename: 'v.webm',
            contentType: 'video/webm',
            content: taggedWebm(levels3[idx]!),
          },
        ])
        const res = await ctx.request({
          method: 'PUT',
          url: `/api/games/${game3.id}/players/${player.id}/rounds/${round}`,
          headers: { ...authHeaders(token), 'content-type': mp.contentType },
          payload: mp.body,
        })
        expect(res.statusCode).toBe(202)
      }
    }

    const game4 = makeCreateGameBody(4)
    expect(
      (
        await ctx.request({
          method: 'POST',
          url: '/api/games',
          headers: authHeaders(token),
          payload: game4,
        })
      ).statusCode,
    ).toBe(201)

    const levels4 = [9, 9, 7, 4]
    for (let idx = 0; idx < 4; idx++) {
      const player = game4.players[idx]!
      for (let round = 1; round <= 4; round++) {
        const mp = buildMultipartPayload([
          {
            name: 'video',
            filename: 'v.webm',
            contentType: 'video/webm',
            content: taggedWebm(levels4[idx]!),
          },
        ])
        const res = await ctx.request({
          method: 'PUT',
          url: `/api/games/${game4.id}/players/${player.id}/rounds/${round}`,
          headers: { ...authHeaders(token), 'content-type': mp.contentType },
          payload: mp.body,
        })
        expect(res.statusCode).toBe(202)
      }
    }

    await ctx.scoringQueue.waitForIdle()

    const detail3 = gameDetailResponseSchema.parse(
      (
        await ctx.request({
          method: 'GET',
          url: `/api/games/${game3.id}`,
          headers: authHeaders(token),
        })
      ).json(),
    )
    expect(detail3.players.map((p) => p.finalRank)).toEqual([1, 1, 3])

    const detail4 = gameDetailResponseSchema.parse(
      (
        await ctx.request({
          method: 'GET',
          url: `/api/games/${game4.id}`,
          headers: authHeaders(token),
        })
      ).json(),
    )
    expect(detail4.players.map((p) => p.finalRank)).toEqual([1, 1, 3, 4])
  })

  it('blocks cross-device access with 404 and cross-device game ID reuse with 409', async () => {
    ctx = await createTestApp({ pool: db.pool, databaseUrl: db.databaseUrl })

    const ownerToken = await registerDevice(ctx)
    const otherToken = await registerDevice(ctx)
    const gameBody = makeCreateGameBody(3)

    expect(
      (
        await ctx.request({
          method: 'POST',
          url: '/api/games',
          headers: authHeaders(ownerToken),
          payload: gameBody,
        })
      ).statusCode,
    ).toBe(201)

    const mp = buildMultipartPayload([
      { name: 'video', filename: 'v.webm', contentType: 'video/webm', content: makeWebmPayload() },
      { name: 'thumbnail', filename: 't.jpg', contentType: 'image/jpeg', content: makeJpegPayload() },
    ])
    const uploadRes = await ctx.request({
      method: 'PUT',
      url: `/api/games/${gameBody.id}/players/${gameBody.players[0]!.id}/rounds/1`,
      headers: { ...authHeaders(ownerToken), 'content-type': mp.contentType },
      payload: mp.body,
    })
    expect(uploadRes.statusCode).toBe(202)
    const perf = performanceResponseSchema.parse(uploadRes.json())
    await ctx.scoringQueue.waitForIdle()

    const reuseRes = await ctx.request({
      method: 'POST',
      url: '/api/games',
      headers: authHeaders(otherToken),
      payload: gameBody,
    })
    expect(reuseRes.statusCode).toBe(409)
    expect(errorResponseSchema.parse(reuseRes.json()).error.code).toBe('CONFLICT')

    const getRes = await ctx.request({
      method: 'GET',
      url: `/api/games/${gameBody.id}`,
      headers: authHeaders(otherToken),
    })
    expect(getRes.statusCode).toBe(404)

    const putRoundRes = await ctx.request({
      method: 'PUT',
      url: `/api/games/${gameBody.id}/players/${gameBody.players[0]!.id}/rounds/2`,
      headers: { ...authHeaders(otherToken), 'content-type': mp.contentType },
      payload: mp.body,
    })
    expect(putRoundRes.statusCode).toBe(404)

    const putMissingRes = await ctx.request({
      method: 'PUT',
      url: `/api/games/${gameBody.id}/players/${gameBody.players[0]!.id}/rounds/2/missing`,
      headers: authHeaders(otherToken),
    })
    expect(putMissingRes.statusCode).toBe(404)

    const rescoreRes = await ctx.request({
      method: 'POST',
      url: `/api/games/${gameBody.id}/rescore`,
      headers: authHeaders(otherToken),
    })
    expect(rescoreRes.statusCode).toBe(404)

    const videoUrlRes = await ctx.request({
      method: 'GET',
      url: `/api/performances/${perf.id}/video`,
      headers: authHeaders(otherToken),
    })
    expect(videoUrlRes.statusCode).toBe(404)

    const thumbUrlRes = await ctx.request({
      method: 'GET',
      url: `/api/performances/${perf.id}/thumbnail`,
      headers: authHeaders(otherToken),
    })
    expect(thumbUrlRes.statusCode).toBe(404)

    const deleteRes = await ctx.request({
      method: 'DELETE',
      url: `/api/games/${gameBody.id}`,
      headers: authHeaders(otherToken),
    })
    expect(deleteRes.statusCode).toBe(404)

    const ownerCheck = await ctx.request({
      method: 'GET',
      url: `/api/games/${gameBody.id}`,
      headers: authHeaders(ownerToken),
    })
    expect(ownerCheck.statusCode).toBe(200)
  })

  it('enforces idempotency and concurrency safety for games and performance uploads', async () => {
    ctx = await createTestApp({ pool: db.pool, databaseUrl: db.databaseUrl })
    const token = await registerDevice(ctx)
    const body = makeCreateGameBody(3)

    const [createA, createB] = await Promise.all([
      ctx.request({
        method: 'POST',
        url: '/api/games',
        headers: authHeaders(token),
        payload: body,
      }),
      ctx.request({
        method: 'POST',
        url: '/api/games',
        headers: authHeaders(token),
        payload: body,
      }),
    ])
    expect([createA.statusCode, createB.statusCode].sort()).toEqual([200, 201])
    expect(createGameResponseSchema.parse(createA.json()).id).toBe(body.id)
    expect(createGameResponseSchema.parse(createB.json()).id).toBe(body.id)

    const replayRes = await ctx.request({
      method: 'POST',
      url: '/api/games',
      headers: authHeaders(token),
      payload: body,
    })
    expect(replayRes.statusCode).toBe(200)

    const conflictRes = await ctx.request({
      method: 'POST',
      url: '/api/games',
      headers: authHeaders(token),
      payload: { ...body, line: '완전히 다른 대사예요.' },
    })
    expect(conflictRes.statusCode).toBe(409)

    const player0 = body.players[0]!
    const firstContent = makeWebmPayload(128)
    const secondContent = makeWebmPayload(256)
    const mp1 = buildMultipartPayload([
      { name: 'video', filename: 'first.webm', contentType: 'video/webm', content: firstContent },
    ])
    const mp2 = buildMultipartPayload([
      { name: 'video', filename: 'second.webm', contentType: 'video/webm', content: secondContent },
    ])

    const upload1 = await ctx.request({
      method: 'PUT',
      url: `/api/games/${body.id}/players/${player0.id}/rounds/1`,
      headers: { ...authHeaders(token), 'content-type': mp1.contentType },
      payload: mp1.body,
    })
    expect(upload1.statusCode).toBe(202)
    const perf1 = performanceResponseSchema.parse(upload1.json())

    const uploadDup = await ctx.request({
      method: 'PUT',
      url: `/api/games/${body.id}/players/${player0.id}/rounds/1`,
      headers: { ...authHeaders(token), 'content-type': mp2.contentType },
      payload: mp2.body,
    })
    expect(uploadDup.statusCode).toBe(200)
    expect(performanceResponseSchema.parse(uploadDup.json()).id).toBe(perf1.id)

    const savedBytes = await readFile(
      path.join(ctx.mediaDir, 'games', body.id, `${perf1.id}.webm`),
    )
    expect(savedBytes.equals(firstContent)).toBe(true)

    const missingConflict = await ctx.request({
      method: 'PUT',
      url: `/api/games/${body.id}/players/${player0.id}/rounds/1/missing`,
      headers: authHeaders(token),
    })
    expect(missingConflict.statusCode).toBe(409)
    expect(errorResponseSchema.parse(missingConflict.json()).error.code).toBe('CONFLICT')

    const mpConcurrentA = buildMultipartPayload([
      { name: 'video', filename: 'a.webm', contentType: 'video/webm', content: makeWebmPayload(90) },
    ])
    const mpConcurrentB = buildMultipartPayload([
      { name: 'video', filename: 'b.webm', contentType: 'video/webm', content: makeWebmPayload(110) },
    ])
    const [concA, concB] = await Promise.all([
      ctx.request({
        method: 'PUT',
        url: `/api/games/${body.id}/players/${player0.id}/rounds/2`,
        headers: { ...authHeaders(token), 'content-type': mpConcurrentA.contentType },
        payload: mpConcurrentA.body,
      }),
      ctx.request({
        method: 'PUT',
        url: `/api/games/${body.id}/players/${player0.id}/rounds/2`,
        headers: { ...authHeaders(token), 'content-type': mpConcurrentB.contentType },
        payload: mpConcurrentB.body,
      }),
    ])
    expect([concA.statusCode, concB.statusCode].sort()).toEqual([200, 202])
    const perfA = performanceResponseSchema.parse(concA.json())
    const perfB = performanceResponseSchema.parse(concB.json())
    expect(perfA.id).toBe(perfB.id)

    await ctx.scoringQueue.waitForIdle()

    const dbRows = await db.pool.query<{ id: string }>(
      'SELECT id FROM performances WHERE player_id = $1 AND round_no = 2',
      [player0.id],
    )
    expect(dbRows.rows).toHaveLength(1)

    const gameFiles = await readdir(path.join(ctx.mediaDir, 'games', body.id))
    expect(gameFiles).toHaveLength(2)
    expect(await listTempFiles(ctx.mediaDir)).toEqual([])
  })

  it('rejects spoofed MIME types, oversize uploads, and missing video part without leaving temp files', async () => {
    ctx = await createTestApp({ pool: db.pool, databaseUrl: db.databaseUrl })
    const token = await registerDevice(ctx)
    const body = makeCreateGameBody(3)
    const playerId = body.players[0]!.id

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

    const spoofCases = [
      buildMultipartPayload([
        { name: 'video', filename: 'fake.webm', contentType: 'video/webm', content: makePngPayload() },
      ]),
      buildMultipartPayload([
        {
          name: 'video',
          filename: 'text.webm',
          contentType: 'video/webm',
          content: Buffer.from('not a video file at all', 'utf8'),
        },
      ]),
      buildMultipartPayload([
        { name: 'video', filename: 'wrong.mp4', contentType: 'video/mp4', content: makeWebmPayload() },
      ]),
      buildMultipartPayload([
        { name: 'video', filename: 'ok.webm', contentType: 'video/webm', content: makeWebmPayload() },
        { name: 'thumbnail', filename: 'fake.jpg', contentType: 'image/jpeg', content: makePngPayload() },
      ]),
    ]

    for (const mp of spoofCases) {
      const res = await ctx.request({
        method: 'PUT',
        url: `/api/games/${body.id}/players/${playerId}/rounds/1`,
        headers: { ...authHeaders(token), 'content-type': mp.contentType },
        payload: mp.body,
      })
      expect(res.statusCode).toBe(415)
      expect(errorResponseSchema.parse(res.json()).error.code).toBe('UNSUPPORTED_MEDIA_TYPE')
    }

    const missingVideoMp = buildMultipartPayload([
      { name: 'thumbnail', filename: 't.jpg', contentType: 'image/jpeg', content: makeJpegPayload() },
    ])
    const missingVideoRes = await ctx.request({
      method: 'PUT',
      url: `/api/games/${body.id}/players/${playerId}/rounds/1`,
      headers: { ...authHeaders(token), 'content-type': missingVideoMp.contentType },
      payload: missingVideoMp.body,
    })
    expect(missingVideoRes.statusCode).toBe(400)
    expect(errorResponseSchema.parse(missingVideoRes.json()).error.code).toBe('VALIDATION_ERROR')

    const oversizeThumbMp = buildMultipartPayload([
      { name: 'video', filename: 'ok.webm', contentType: 'video/webm', content: makeWebmPayload() },
      {
        name: 'thumbnail',
        filename: 'big.jpg',
        contentType: 'image/jpeg',
        content: makeJpegPayload(MAX_THUMBNAIL_BYTES + 1024),
      },
    ])
    const oversizeThumbRes = await ctx.request({
      method: 'PUT',
      url: `/api/games/${body.id}/players/${playerId}/rounds/1`,
      headers: { ...authHeaders(token), 'content-type': oversizeThumbMp.contentType },
      payload: oversizeThumbMp.body,
    })
    expect(oversizeThumbRes.statusCode).toBe(413)
    expect(errorResponseSchema.parse(oversizeThumbRes.json()).error.code).toBe('PAYLOAD_TOO_LARGE')

    const oversizeVideoMp = buildMultipartPayload([
      {
        name: 'video',
        filename: 'huge.webm',
        contentType: 'video/webm',
        content: makeWebmPayload(MAX_VIDEO_BYTES + 1024),
      },
    ])
    const oversizeVideoRes = await ctx.request({
      method: 'PUT',
      url: `/api/games/${body.id}/players/${playerId}/rounds/1`,
      headers: { ...authHeaders(token), 'content-type': oversizeVideoMp.contentType },
      payload: oversizeVideoMp.body,
    })
    expect(oversizeVideoRes.statusCode).toBe(413)
    expect(errorResponseSchema.parse(oversizeVideoRes.json()).error.code).toBe('PAYLOAD_TOO_LARGE')

    expect(await listTempFiles(ctx.mediaDir)).toEqual([])
  })
})
