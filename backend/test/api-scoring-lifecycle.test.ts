import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import {
  errorResponseSchema,
  gameDetailResponseSchema,
  performanceResponseSchema,
  rescoreResponseSchema,
} from '../src/contracts.js'
import { MockScorer } from '../src/scoring/mock-scorer.js'
import {
  authHeaders,
  buildMultipartPayload,
  createTestApp,
  listTempFiles,
  makeCreateGameBody,
  makeWebmPayload,
  registerDevice,
  type TestAppContext,
} from './helpers/api.js'
import { createTestDatabase, type TestDatabase } from './helpers/pg.js'

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath)
    return true
  } catch {
    return false
  }
}

describe('API scoring lifecycle, rescore, recovery, and delete safety', () => {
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

  it('marks failed after retry exhaustion and completes game after POST /rescore', async () => {
    let shouldFailTarget = true
    let scoredCallCount = 0
    const targetEmotion = '놀람'

    ctx = await createTestApp({
      pool: db.pool,
      databaseUrl: db.databaseUrl,
      scoringQueueOptions: { maxRetries: 1, timeoutMs: 2000 },
      scorer: new MockScorer({
        handler: async (input) => {
          if (input.emotion === targetEmotion && shouldFailTarget) {
            throw new Error('Transient upstream failure')
          }
          scoredCallCount += 1
          return {
            face: 8,
            voice: 8,
            acting: 8,
            comment: '잘했어요.',
            model: 'mock-v1',
            promptVersion: 'v1',
          }
        },
      }),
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

    const [p0, p1, p2] = body.players
    for (let round = 1; round <= 4; round++) {
      const mp = buildMultipartPayload([
        { name: 'video', filename: 'v.webm', contentType: 'video/webm', content: makeWebmPayload() },
      ])
      expect(
        (
          await ctx.request({
            method: 'PUT',
            url: `/api/games/${body.id}/players/${p0!.id}/rounds/${round}`,
            headers: { ...authHeaders(token), 'content-type': mp.contentType },
            payload: mp.body,
          })
        ).statusCode,
      ).toBe(202)
    }

    for (const player of [p1!, p2!]) {
      for (let round = 1; round <= 4; round++) {
        expect(
          (
            await ctx.request({
              method: 'PUT',
              url: `/api/games/${body.id}/players/${player.id}/rounds/${round}/missing`,
              headers: authHeaders(token),
            })
          ).statusCode,
        ).toBe(200)
      }
    }

    await ctx.scoringQueue.waitForIdle()

    const beforeRescore = gameDetailResponseSchema.parse(
      (
        await ctx.request({
          method: 'GET',
          url: `/api/games/${body.id}`,
          headers: authHeaders(token),
        })
      ).json(),
    )
    expect(beforeRescore.status).toBe('playing')
    const p0Perfs = beforeRescore.players[0]!.performances
    const failedPerf = p0Perfs.find((p) => p.roundNo === 4)!
    expect(failedPerf.status).toBe('failed')
    expect(p0Perfs.filter((p) => p.status === 'scored')).toHaveLength(3)
    expect(scoredCallCount).toBe(3)

    shouldFailTarget = false
    const rescoreRes = await ctx.request({
      method: 'POST',
      url: `/api/games/${body.id}/rescore`,
      headers: authHeaders(token),
    })
    expect(rescoreRes.statusCode).toBe(202)
    const rescoreBody = rescoreResponseSchema.parse(rescoreRes.json())
    expect(rescoreBody).toEqual({
      queuedCount: 1,
      performanceIds: [failedPerf.id],
    })

    await ctx.scoringQueue.waitForIdle()
    expect(scoredCallCount).toBe(4)

    const afterRescore = gameDetailResponseSchema.parse(
      (
        await ctx.request({
          method: 'GET',
          url: `/api/games/${body.id}`,
          headers: authHeaders(token),
        })
      ).json(),
    )
    expect(afterRescore.status).toBe('completed')
    expect(afterRescore.players[0]!.totalScore).toBe(320)
    expect(afterRescore.players[0]!.finalRank).toBe(1)

    const noopRescore = await ctx.request({
      method: 'POST',
      url: `/api/games/${body.id}/rescore`,
      headers: authHeaders(token),
    })
    expect(noopRescore.statusCode).toBe(200)
    expect(rescoreResponseSchema.parse(noopRescore.json())).toEqual({
      queuedCount: 0,
      performanceIds: [],
    })
  })

  it('finalizes cleanly once when the last 2 scorings complete simultaneously', async () => {
    let releaseBarrier: (() => void) | null = null
    let arrived = 0
    const barrier = new Promise<void>((resolve) => {
      releaseBarrier = resolve
    })

    ctx = await createTestApp({
      pool: db.pool,
      databaseUrl: db.databaseUrl,
      scoringQueueOptions: { maxConcurrency: 4 },
      scorer: new MockScorer({
        handler: async () => {
          arrived += 1
          if (arrived === 2) {
            releaseBarrier?.()
          }
          await barrier
          return {
            face: 10,
            voice: 10,
            acting: 10,
            comment: '완벽한 연기!',
            model: 'mock-v1',
            promptVersion: 'v1',
          }
        },
      }),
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

    const [p0, p1, p2] = body.players
    for (let round = 1; round <= 4; round++) {
      expect(
        (
          await ctx.request({
            method: 'PUT',
            url: `/api/games/${body.id}/players/${p0!.id}/rounds/${round}/missing`,
            headers: authHeaders(token),
          })
        ).statusCode,
      ).toBe(200)
    }
    for (const player of [p1!, p2!]) {
      for (let round = 1; round <= 3; round++) {
        expect(
          (
            await ctx.request({
              method: 'PUT',
              url: `/api/games/${body.id}/players/${player.id}/rounds/${round}/missing`,
              headers: authHeaders(token),
            })
          ).statusCode,
        ).toBe(200)
      }
    }

    const mp1 = buildMultipartPayload([
      { name: 'video', filename: 'v1.webm', contentType: 'video/webm', content: makeWebmPayload() },
    ])
    const mp2 = buildMultipartPayload([
      { name: 'video', filename: 'v2.webm', contentType: 'video/webm', content: makeWebmPayload() },
    ])
    const [up1, up2] = await Promise.all([
      ctx.request({
        method: 'PUT',
        url: `/api/games/${body.id}/players/${p1!.id}/rounds/4`,
        headers: { ...authHeaders(token), 'content-type': mp1.contentType },
        payload: mp1.body,
      }),
      ctx.request({
        method: 'PUT',
        url: `/api/games/${body.id}/players/${p2!.id}/rounds/4`,
        headers: { ...authHeaders(token), 'content-type': mp2.contentType },
        payload: mp2.body,
      }),
    ])
    expect(up1.statusCode).toBe(202)
    expect(up2.statusCode).toBe(202)

    await ctx.scoringQueue.waitForIdle()

    const detail = gameDetailResponseSchema.parse(
      (
        await ctx.request({
          method: 'GET',
          url: `/api/games/${body.id}`,
          headers: authHeaders(token),
        })
      ).json(),
    )
    expect(detail.status).toBe('completed')
    expect(detail.players.map((p) => ({ total: p.totalScore, rank: p.finalRank }))).toEqual([
      { total: 0, rank: 3 },
      { total: 100, rank: 1 },
      { total: 100, rank: 1 },
    ])
  })

  it('recovers pending and scoring performances across server restart', async () => {
    const sharedMediaDir = await mkdtemp(path.join(os.tmpdir(), 'actor-party-restart-'))
    try {
      const app1 = await createTestApp({
        pool: db.pool,
        databaseUrl: db.databaseUrl,
        mediaDir: sharedMediaDir,
      })

      const token = await registerDevice(app1)
      const body = makeCreateGameBody(3)
      expect(
        (
          await app1.request({
            method: 'POST',
            url: '/api/games',
            headers: authHeaders(token),
            payload: body,
          })
        ).statusCode,
      ).toBe(201)

      const [p0, p1, p2] = body.players
      for (const player of [p1!, p2!]) {
        for (let round = 1; round <= 4; round++) {
          expect(
            (
              await app1.request({
                method: 'PUT',
                url: `/api/games/${body.id}/players/${player.id}/rounds/${round}/missing`,
                headers: authHeaders(token),
              })
            ).statusCode,
          ).toBe(200)
        }
      }
      for (const round of [1, 2]) {
        expect(
          (
            await app1.request({
              method: 'PUT',
              url: `/api/games/${body.id}/players/${p0!.id}/rounds/${round}/missing`,
              headers: authHeaders(token),
            })
          ).statusCode,
        ).toBe(200)
      }

      await app1.close()

      const gameDir = path.join(sharedMediaDir, 'games', body.id)
      await mkdir(gameDir, { recursive: true })

      const pendingRow = await db.pool.query<{ id: string }>(
        `INSERT INTO performances (player_id, round_no, status, video_path, video_mime)
         VALUES ($1, 3, 'pending', 'placeholder', 'video/webm')
         RETURNING id`,
        [p0!.id],
      )
      const pendingId = pendingRow.rows[0]!.id
      const pendingRel = `games/${body.id}/${pendingId}.webm`
      await db.pool.query('UPDATE performances SET video_path = $2 WHERE id = $1', [
        pendingId,
        pendingRel,
      ])
      await writeFile(path.join(sharedMediaDir, pendingRel), makeWebmPayload())

      const scoringRow = await db.pool.query<{ id: string }>(
        `INSERT INTO performances (player_id, round_no, status, video_path, video_mime)
         VALUES ($1, 4, 'scoring', 'placeholder', 'video/webm')
         RETURNING id`,
        [p0!.id],
      )
      const scoringId = scoringRow.rows[0]!.id
      const scoringRel = `games/${body.id}/${scoringId}.webm`
      await db.pool.query('UPDATE performances SET video_path = $2 WHERE id = $1', [
        scoringId,
        scoringRel,
      ])
      await writeFile(path.join(sharedMediaDir, scoringRel), makeWebmPayload())

      const app2 = await createTestApp({
        pool: db.pool,
        databaseUrl: db.databaseUrl,
        mediaDir: sharedMediaDir,
        scorer: new MockScorer({
          handler: async () => ({
            face: 9,
            voice: 9,
            acting: 9,
            comment: '복구 채점 완료.',
            model: 'mock-v1',
            promptVersion: 'v1',
          }),
        }),
      })
      ctx = app2

      const recoveredCount = await app2.scoringQueue.recoverPending()
      expect(recoveredCount).toBe(2)
      await app2.scoringQueue.waitForIdle()

      const detail = gameDetailResponseSchema.parse(
        (
          await app2.request({
            method: 'GET',
            url: `/api/games/${body.id}`,
            headers: authHeaders(token),
          })
        ).json(),
      )
      expect(detail.status).toBe('completed')
      expect(detail.players[0]!.totalScore).toBe(180)
      expect(detail.players[0]!.finalRank).toBe(1)
    } finally {
      if (ctx) {
        await ctx.close()
        ctx = null
      }
      await rm(sharedMediaDir, { recursive: true, force: true })
    }
  })

  it('cancels active scoring and removes DB rows and media dir on DELETE during scoring', async () => {
    let scoringStartedResolve: (() => void) | null = null
    const scoringStarted = new Promise<void>((resolve) => {
      scoringStartedResolve = resolve
    })
    let scorerReturned = false

    ctx = await createTestApp({
      pool: db.pool,
      databaseUrl: db.databaseUrl,
      scorer: new MockScorer({
        handler: async (_input, signal) => {
          scoringStartedResolve?.()
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, 120)
            signal.addEventListener(
              'abort',
              () => {
                clearTimeout(timer)
                resolve()
              },
              { once: true },
            )
          })
          scorerReturned = true
          return {
            face: 10,
            voice: 10,
            acting: 10,
            comment: '삭제된 게임의 점수',
            model: 'mock-v1',
            promptVersion: 'v1',
          }
        },
      }),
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
      { name: 'video', filename: 'v.webm', contentType: 'video/webm', content: makeWebmPayload() },
    ])
    const uploadRes = await ctx.request({
      method: 'PUT',
      url: `/api/games/${body.id}/players/${body.players[0]!.id}/rounds/1`,
      headers: { ...authHeaders(token), 'content-type': mp.contentType },
      payload: mp.body,
    })
    expect(uploadRes.statusCode).toBe(202)
    performanceResponseSchema.parse(uploadRes.json())

    await scoringStarted

    const gameDir = path.join(ctx.mediaDir, 'games', body.id)
    expect(await pathExists(gameDir)).toBe(true)

    const deleteRes = await ctx.request({
      method: 'DELETE',
      url: `/api/games/${body.id}`,
      headers: authHeaders(token),
    })
    expect(deleteRes.statusCode).toBe(204)
    expect(deleteRes.body).toBe('')

    await ctx.scoringQueue.waitForIdle()
    await new Promise((resolve) => setTimeout(resolve, 160))

    expect(scorerReturned).toBe(true)
    expect(await pathExists(gameDir)).toBe(false)

    const getRes = await ctx.request({
      method: 'GET',
      url: `/api/games/${body.id}`,
      headers: authHeaders(token),
    })
    expect(getRes.statusCode).toBe(404)

    const gameRows = await db.pool.query('SELECT id FROM games WHERE id = $1', [body.id])
    const playerRows = await db.pool.query('SELECT id FROM players WHERE game_id = $1', [body.id])
    const perfRows = await db.pool.query(
      'SELECT id FROM performances WHERE player_id = ANY($1::uuid[])',
      [body.players.map((p) => p.id)],
    )
    expect(gameRows.rows).toHaveLength(0)
    expect(playerRows.rows).toHaveLength(0)
    expect(perfRows.rows).toHaveLength(0)
  })

  it('rejects mid-upload commit with 404 and leaves no files when game is deleted during upload', async () => {
    ctx = await createTestApp({ pool: db.pool, databaseUrl: db.databaseUrl })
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
      {
        name: 'video',
        filename: 'mid.webm',
        contentType: 'video/webm',
        content: makeWebmPayload(2048),
      },
    ])
    const splitAt = Math.floor(mp.body.length / 2)
    const firstHalf = mp.body.subarray(0, splitAt)
    const secondHalf = mp.body.subarray(splitAt)

    const uploadPromise = new Promise<{ statusCode: number; body: string }>((resolve, reject) => {
      const target = new URL(
        `/api/games/${body.id}/players/${body.players[0]!.id}/rounds/1`,
        ctx!.baseUrl,
      )
      const req = http.request(
        target,
        {
          method: 'PUT',
          headers: {
            ...authHeaders(token),
            'content-type': mp.contentType,
            'transfer-encoding': 'chunked',
          },
        },
        (res) => {
          const chunks: Buffer[] = []
          res.on('data', (c: Buffer) => chunks.push(c))
          res.on('end', () => {
            resolve({
              statusCode: res.statusCode ?? 0,
              body: Buffer.concat(chunks).toString('utf8'),
            })
          })
        },
      )
      req.on('error', reject)
      req.write(firstHalf)

      void (async () => {
        await new Promise((r) => setTimeout(r, 40))
        const delRes = await ctx!.request({
          method: 'DELETE',
          url: `/api/games/${body.id}`,
          headers: authHeaders(token),
        })
        expect(delRes.statusCode).toBe(204)
        req.end(secondHalf)
      })().catch(reject)
    })

    const uploadRes = await uploadPromise
    expect(uploadRes.statusCode).toBe(404)
    expect(errorResponseSchema.parse(JSON.parse(uploadRes.body)).error.code).toBe('NOT_FOUND')
    expect(await pathExists(path.join(ctx.mediaDir, 'games', body.id))).toBe(false)
    expect(await listTempFiles(ctx.mediaDir)).toEqual([])
  })
})
