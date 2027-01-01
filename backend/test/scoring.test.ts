import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { generateDeviceToken, hashDeviceToken } from '../src/auth.js'
import { MediaStorage } from '../src/media/storage.js'
import { MockScorer } from '../src/scoring/mock-scorer.js'
import { ScoringQueue } from '../src/scoring/queue.js'
import { computeWeightedScore, type ScorerInput } from '../src/scoring/scorer.js'
import { createTestDatabase, type TestDatabase } from './helpers/pg.js'

interface SeededGame {
  readonly deviceId: string
  readonly gameId: string
  readonly playerIds: readonly string[]
}

async function seedGame(db: TestDatabase, playerNames: readonly string[]): Promise<SeededGame> {
  const tokenHash = hashDeviceToken(generateDeviceToken())
  const deviceRes = await db.pool.query<{ id: string }>(
    'INSERT INTO devices (token_hash) VALUES ($1) RETURNING id',
    [tokenHash],
  )
  const deviceId = deviceRes.rows[0]!.id
  const gameId = randomUUID()

  await db.pool.query(
    `INSERT INTO games (id, device_id, line, emotions, player_count, status, scorer, consent_version)
     VALUES ($1, $2, $3, $4, $5, 'playing', 'mock', 'v1')`,
    [gameId, deviceId, '우리 지금 당장 떠나야 해.', ['분노', '기쁨', '슬픔', '놀람'], playerNames.length],
  )

  const playerIds: string[] = []
  for (let i = 0; i < playerNames.length; i++) {
    const playerId = randomUUID()
    playerIds.push(playerId)
    await db.pool.query(
      `INSERT INTO players (id, game_id, position, name)
       VALUES ($1, $2, $3, $4)`,
      [playerId, gameId, i, playerNames[i]],
    )
  }

  return { deviceId, gameId, playerIds }
}

async function insertPerformance(
  db: TestDatabase,
  params: {
    readonly gameId: string
    readonly playerId: string
    readonly roundNo: number
    readonly status: 'pending' | 'scoring' | 'scored' | 'failed'
    readonly faceScore?: number
    readonly voiceScore?: number
    readonly actingScore?: number
    readonly comment?: string
  },
): Promise<string> {
  const perfId = randomUUID()
  const videoPath = `games/${params.gameId}/${perfId}.webm`

  if (params.status === 'scored') {
    await db.pool.query(
      `INSERT INTO performances (
         id, player_id, round_no, status,
         face_score, voice_score, acting_score, comment,
         video_path, video_mime, model, prompt_version, scoring_duration_ms, scored_at
       )
       VALUES ($1, $2, $3, 'scored', $4, $5, $6, $7, $8, 'video/webm', 'mock-v1', 'v1', 10, now())`,
      [
        perfId,
        params.playerId,
        params.roundNo,
        params.faceScore ?? 40,
        params.voiceScore ?? 24,
        params.actingScore ?? 16,
        params.comment ?? '좋았어요.',
        videoPath,
      ],
    )
  } else {
    await db.pool.query(
      `INSERT INTO performances (id, player_id, round_no, status, video_path, video_mime)
       VALUES ($1, $2, $3, $4, $5, 'video/webm')`,
      [perfId, params.playerId, params.roundNo, params.status, videoPath],
    )
  }

  return perfId
}

describe('computeWeightedScore', () => {
  it('computes weighted scores and truncates comments to 35 Unicode code points', () => {
    const longComment = '😀'.repeat(40)
    const result = computeWeightedScore({
      face: 8.6,
      voice: 7.4,
      acting: 9.5,
      comment: `  ${longComment}  `,
      model: 'mock-v1',
      promptVersion: 'v1',
    })

    expect(result.faceScore).toBe(43)
    expect(result.voiceScore).toBe(22)
    expect(result.actingScore).toBe(19)
    expect(result.score).toBe(84)
    expect(Array.from(result.comment)).toHaveLength(35)
    expect(result.comment).toBe('😀'.repeat(35))
  })

  it('applies weights before rounding fractional inputs and preserves 0 and 10 boundaries', () => {
    const fractional = computeWeightedScore({
      face: 7.5,
      voice: 8.5,
      acting: 6.5,
      comment: '섬세한 감정 표현이에요.',
      model: 'mock-v1',
      promptVersion: 'v1',
    })
    expect(fractional.faceScore).toBe(38)
    expect(fractional.voiceScore).toBe(26)
    expect(fractional.actingScore).toBe(13)
    expect(fractional.score).toBe(77)

    const zero = computeWeightedScore({
      face: 0,
      voice: 0,
      acting: 0,
      comment: '최소 점수 경계예요.',
      model: 'mock-v1',
      promptVersion: 'v1',
    })
    expect(zero.faceScore).toBe(0)
    expect(zero.voiceScore).toBe(0)
    expect(zero.actingScore).toBe(0)
    expect(zero.score).toBe(0)

    const max = computeWeightedScore({
      face: 10,
      voice: 10,
      acting: 10,
      comment: '최대 점수 경계예요.',
      model: 'mock-v1',
      promptVersion: 'v1',
    })
    expect(max.faceScore).toBe(50)
    expect(max.voiceScore).toBe(30)
    expect(max.actingScore).toBe(20)
    expect(max.score).toBe(100)
  })

  it('rejects out-of-range, non-finite scores and empty comments', () => {
    const base = {
      face: 8,
      voice: 8,
      acting: 8,
      comment: '좋아요',
      model: 'mock-v1',
      promptVersion: 'v1',
    }

    expect(() => computeWeightedScore({ ...base, face: -1 })).toThrow()
    expect(() => computeWeightedScore({ ...base, voice: 11 })).toThrow()
    expect(() => computeWeightedScore({ ...base, acting: Number.NaN })).toThrow()
    expect(() => computeWeightedScore({ ...base, face: Number.POSITIVE_INFINITY })).toThrow()
    expect(() => computeWeightedScore({ ...base, comment: '   ' })).toThrow()
  })
})

describe('ScoringQueue with real PostgreSQL', () => {
  let db: TestDatabase
  let mediaRoot: string
  let storage: MediaStorage

  beforeAll(async () => {
    db = await createTestDatabase()
  })

  afterAll(async () => {
    await db.close()
  })

  beforeEach(async () => {
    mediaRoot = await mkdtemp(path.join(os.tmpdir(), 'actor-party-scoring-'))
    storage = new MediaStorage(mediaRoot)
  })

  afterEach(async () => {
    await rm(mediaRoot, { recursive: true, force: true })
  })

  it('retries once on transient error, succeeds on attempt 2, and omits player names from ScorerInput', async () => {
    const seeded = await seedGame(db, ['민수', '지영', '현우'])
    const perfId = await insertPerformance(db, {
      gameId: seeded.gameId,
      playerId: seeded.playerIds[0]!,
      roundNo: 2,
      status: 'pending',
    })

    let attempts = 0
    let observedInput: ScorerInput | null = null
    const scorer = new MockScorer({
      handler: async (input) => {
        attempts += 1
        observedInput = input
        if (attempts === 1) {
          throw new Error('transient network failure')
        }
        return {
          face: 9,
          voice: 8,
          acting: 7,
          comment: '재시도 끝에 멋진 감정이 나왔어요.',
          model: 'mock-v1',
          promptVersion: 'v1',
        }
      },
    })

    const queue = new ScoringQueue({ pool: db.pool, storage, scorer, maxRetries: 1 })
    queue.enqueue(perfId)
    await queue.waitForIdle()

    expect(attempts).toBe(2)
    expect(observedInput).not.toBeNull()
    expect(Object.keys(observedInput!).sort()).toEqual([
      'emotion',
      'line',
      'videoMime',
      'videoPath',
    ])
    expect(observedInput!.emotion).toBe('기쁨')

    const row = (
      await db.pool.query<{
        status: string
        face_score: number
        voice_score: number
        acting_score: number
        score: number
        comment: string
        scoring_duration_ms: number
      }>(
        `SELECT status, face_score, voice_score, acting_score, score, comment, scoring_duration_ms
         FROM performances WHERE id = $1`,
        [perfId],
      )
    ).rows[0]

    expect(row).toMatchObject({
      status: 'scored',
      face_score: 45,
      voice_score: 24,
      acting_score: 14,
      score: 83,
      comment: '재시도 끝에 멋진 감정이 나왔어요.',
    })
    expect(row!.scoring_duration_ms).toBeGreaterThanOrEqual(0)
  })

  it('times out, retries once, and marks performance as failed when all attempts time out', async () => {
    const seeded = await seedGame(db, ['민수', '지영', '현우'])
    const perfId = await insertPerformance(db, {
      gameId: seeded.gameId,
      playerId: seeded.playerIds[0]!,
      roundNo: 1,
      status: 'pending',
    })

    let attempts = 0
    const scorer = new MockScorer({
      handler: (_input, signal) =>
        new Promise((_resolve, reject) => {
          attempts += 1
          signal.addEventListener('abort', () => reject(new Error(String(signal.reason))), {
            once: true,
          })
        }),
    })

    const queue = new ScoringQueue({
      pool: db.pool,
      storage,
      scorer,
      timeoutMs: 50,
      maxRetries: 1,
    })
    queue.enqueue(perfId)
    await queue.waitForIdle()

    expect(attempts).toBe(2)

    const row = (
      await db.pool.query<{ status: string; score: number | null; scoring_duration_ms: number }>(
        'SELECT status, score, scoring_duration_ms FROM performances WHERE id = $1',
        [perfId],
      )
    ).rows[0]

    expect(row?.status).toBe('failed')
    expect(row?.score).toBeNull()
    expect(row?.scoring_duration_ms).toBeGreaterThanOrEqual(0)
  })

  it('honors maxConcurrency across queued performances', async () => {
    const seeded = await seedGame(db, ['민수', '지영', '현우'])
    const perfIds: string[] = []
    for (let p = 0; p < 3; p++) {
      for (let r = 1; r <= 2; r++) {
        perfIds.push(
          await insertPerformance(db, {
            gameId: seeded.gameId,
            playerId: seeded.playerIds[p]!,
            roundNo: r,
            status: 'pending',
          }),
        )
      }
    }

    let inFlight = 0
    let peakConcurrency = 0
    const scorer = new MockScorer({
      handler: async () => {
        inFlight += 1
        peakConcurrency = Math.max(peakConcurrency, inFlight)
        await new Promise((resolve) => setTimeout(resolve, 30))
        inFlight -= 1
        return {
          face: 7,
          voice: 7,
          acting: 7,
          comment: '안정적인 연기예요.',
          model: 'mock-v1',
          promptVersion: 'v1',
        }
      },
    })

    const queue = new ScoringQueue({
      pool: db.pool,
      storage,
      scorer,
      maxConcurrency: 2,
    })
    for (const id of perfIds) {
      queue.enqueue(id)
    }
    await queue.waitForIdle()

    expect(peakConcurrency).toBe(2)
    const countRes = await db.pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM performances pf
       JOIN players pl ON pl.id = pf.player_id
       WHERE pl.game_id = $1 AND pf.status = 'scored'`,
      [seeded.gameId],
    )
    expect(Number(countRes.rows[0]?.count)).toBe(6)
  })

  it('finalizes a game cleanly under concurrent last-2 scoring with competition tie ranks (1, 1, 3)', async () => {
    const seeded = await seedGame(db, ['민수', '지영', '현우'])

    for (let r = 1; r <= 3; r++) {
      await insertPerformance(db, {
        gameId: seeded.gameId,
        playerId: seeded.playerIds[0]!,
        roundNo: r,
        status: 'scored',
        faceScore: 40,
        voiceScore: 24,
        actingScore: 16,
      })
      await insertPerformance(db, {
        gameId: seeded.gameId,
        playerId: seeded.playerIds[1]!,
        roundNo: r,
        status: 'scored',
        faceScore: 40,
        voiceScore: 24,
        actingScore: 16,
      })
    }
    for (let r = 1; r <= 4; r++) {
      await insertPerformance(db, {
        gameId: seeded.gameId,
        playerId: seeded.playerIds[2]!,
        roundNo: r,
        status: 'scored',
        faceScore: 30,
        voiceScore: 18,
        actingScore: 12,
      })
    }

    const lastPerfA = await insertPerformance(db, {
      gameId: seeded.gameId,
      playerId: seeded.playerIds[0]!,
      roundNo: 4,
      status: 'pending',
    })
    const lastPerfB = await insertPerformance(db, {
      gameId: seeded.gameId,
      playerId: seeded.playerIds[1]!,
      roundNo: 4,
      status: 'pending',
    })

    let barrierCount = 0
    let releaseBarrier!: () => void
    const barrier = new Promise<void>((resolve) => {
      releaseBarrier = resolve
    })

    const scorer = new MockScorer({
      handler: async () => {
        barrierCount += 1
        if (barrierCount === 2) {
          releaseBarrier()
        }
        await barrier
        return {
          face: 8,
          voice: 8,
          acting: 8,
          comment: '최종 라운드까지 완벽했어요.',
          model: 'mock-v1',
          promptVersion: 'v1',
        }
      },
    })

    const queue = new ScoringQueue({ pool: db.pool, storage, scorer, maxConcurrency: 4 })
    queue.enqueue(lastPerfA, seeded.gameId)
    queue.enqueue(lastPerfB, seeded.gameId)
    await queue.waitForIdle()

    const gameRow = (
      await db.pool.query<{ status: string; completed_at: Date | null }>(
        'SELECT status, completed_at FROM games WHERE id = $1',
        [seeded.gameId],
      )
    ).rows[0]
    expect(gameRow?.status).toBe('completed')
    expect(gameRow?.completed_at).not.toBeNull()

    const players = (
      await db.pool.query<{ position: number; total_score: number; final_rank: number }>(
        `SELECT position, total_score, final_rank
         FROM players
         WHERE game_id = $1
         ORDER BY position ASC`,
        [seeded.gameId],
      )
    ).rows

    expect(players).toEqual([
      { position: 0, total_score: 320, final_rank: 1 },
      { position: 1, total_score: 320, final_rank: 1 },
      { position: 2, total_score: 240, final_rank: 3 },
    ])
  })

  it('recovers pending and interrupted scoring rows and finalizes ready playing games on startup', async () => {
    const recoveryGame = await seedGame(db, ['민수', '지영', '현우'])
    const pendingId = await insertPerformance(db, {
      gameId: recoveryGame.gameId,
      playerId: recoveryGame.playerIds[0]!,
      roundNo: 1,
      status: 'pending',
    })
    const interruptedId = await insertPerformance(db, {
      gameId: recoveryGame.gameId,
      playerId: recoveryGame.playerIds[1]!,
      roundNo: 1,
      status: 'scoring',
    })

    const readyGame = await seedGame(db, ['수진', '태호', '유나'])
    for (let p = 0; p < 3; p++) {
      for (let r = 1; r <= 4; r++) {
        await insertPerformance(db, {
          gameId: readyGame.gameId,
          playerId: readyGame.playerIds[p]!,
          roundNo: r,
          status: 'scored',
          faceScore: (10 - p) * 5,
          voiceScore: 24,
          actingScore: 16,
        })
      }
    }

    const scorer = new MockScorer({ minDelayMs: 0, maxDelayMs: 0 })
    const queue = new ScoringQueue({ pool: db.pool, storage, scorer })
    const recoveredCount = await queue.recoverPending()
    await queue.waitForIdle()

    expect(recoveredCount).toBe(2)

    const statuses = (
      await db.pool.query<{ id: string; status: string }>(
        'SELECT id, status FROM performances WHERE id = ANY($1::uuid[])',
        [[pendingId, interruptedId]],
      )
    ).rows
    expect(statuses.every((row) => row.status === 'scored')).toBe(true)

    const readyGameRow = (
      await db.pool.query<{ status: string; completed_at: Date | null }>(
        'SELECT status, completed_at FROM games WHERE id = $1',
        [readyGame.gameId],
      )
    ).rows[0]
    expect(readyGameRow?.status).toBe('completed')
    expect(readyGameRow?.completed_at).not.toBeNull()
  })

  it('leaves interrupted scoring rows recoverable on shutdown without marking them failed', async () => {
    const seeded = await seedGame(db, ['민수', '지영', '현우'])
    const perfId = await insertPerformance(db, {
      gameId: seeded.gameId,
      playerId: seeded.playerIds[0]!,
      roundNo: 1,
      status: 'pending',
    })

    let started!: () => void
    const startedPromise = new Promise<void>((resolve) => {
      started = resolve
    })

    const scorer = new MockScorer({
      handler: (_input, signal) =>
        new Promise((_resolve, reject) => {
          started()
          signal.addEventListener('abort', () => reject(new Error(String(signal.reason))), {
            once: true,
          })
        }),
    })

    const queue = new ScoringQueue({ pool: db.pool, storage, scorer, timeoutMs: 10_000 })
    queue.enqueue(perfId, seeded.gameId)
    await startedPromise
    await queue.shutdown()

    const row = (
      await db.pool.query<{ status: string }>(
        'SELECT status FROM performances WHERE id = $1',
        [perfId],
      )
    ).rows[0]
    expect(row?.status).toBe('scoring')

    const nextQueue = new ScoringQueue({
      pool: db.pool,
      storage,
      scorer: new MockScorer({ minDelayMs: 0, maxDelayMs: 0 }),
    })
    const recovered = await nextQueue.recoverPending()
    await nextQueue.waitForIdle()
    expect(recovered).toBe(1)

    const afterRow = (
      await db.pool.query<{ status: string }>(
        'SELECT status FROM performances WHERE id = $1',
        [perfId],
      )
    ).rows[0]
    expect(afterRow?.status).toBe('scored')
  })

  it('aborts active scoring when cancelGame is called for a deleted game without resurrecting rows', async () => {
    const seeded = await seedGame(db, ['민수', '지영', '현우'])
    const perfId = await insertPerformance(db, {
      gameId: seeded.gameId,
      playerId: seeded.playerIds[0]!,
      roundNo: 1,
      status: 'pending',
    })

    let started!: () => void
    let abortReason: unknown
    const startedPromise = new Promise<void>((resolve) => {
      started = resolve
    })

    const scorer = new MockScorer({
      handler: (_input, signal) =>
        new Promise((_resolve, reject) => {
          started()
          signal.addEventListener(
            'abort',
            () => {
              abortReason = signal.reason
              reject(new Error(String(signal.reason)))
            },
            { once: true },
          )
        }),
    })

    const queue = new ScoringQueue({ pool: db.pool, storage, scorer, timeoutMs: 10_000 })
    queue.enqueue(perfId, seeded.gameId)
    await startedPromise

    await db.pool.query('DELETE FROM games WHERE id = $1', [seeded.gameId])
    queue.cancelGame(seeded.gameId)
    await queue.waitForIdle()

    expect(abortReason).toBe('game_deleted')
    const remaining = await db.pool.query('SELECT id FROM performances WHERE id = $1', [perfId])
    expect(remaining.rows).toHaveLength(0)
  })

  it('re-enqueues a performance requested while its failing attempt is still active', async () => {
    const seeded = await seedGame(db, ['민수', '지영', '현우'])
    const perfId = await insertPerformance(db, {
      gameId: seeded.gameId,
      playerId: seeded.playerIds[0]!,
      roundNo: 1,
      status: 'pending',
    })

    let attempts = 0
    let rescoredDuringActiveWindow = false
    const scorer = new MockScorer({
      handler: async () => {
        attempts += 1
        if (attempts === 1) {
          throw new Error('initial scoring failure')
        }
        return {
          face: 9,
          voice: 8,
          acting: 7,
          comment: '재채점에 성공했어요.',
          model: 'mock-v1',
          promptVersion: 'v1',
        }
      },
    })

    const originalQuery = db.pool.query.bind(db.pool)
    const interceptedPool = new Proxy(db.pool, {
      get(target, prop) {
        if (prop === 'query') {
          return async (...args: Parameters<typeof db.pool.query>) => {
            const result = await originalQuery(...args)
            const sql = typeof args[0] === 'string' ? args[0] : ''
            if (!rescoredDuringActiveWindow && sql.includes("SET status = 'failed'")) {
              rescoredDuringActiveWindow = true
              await originalQuery(
                `UPDATE performances
                 SET status = 'pending'
                 WHERE id = $1
                   AND status = 'failed'`,
                [perfId],
              )
              queue.enqueue(perfId, seeded.gameId)
            }
            return result
          }
        }
        const value = Reflect.get(target, prop, target) as unknown
        return typeof value === 'function' ? value.bind(target) : value
      },
    })

    const queue = new ScoringQueue({
      pool: interceptedPool,
      storage,
      scorer,
      maxRetries: 0,
    })

    queue.enqueue(perfId, seeded.gameId)
    await queue.waitForIdle()

    expect(rescoredDuringActiveWindow).toBe(true)
    expect(attempts).toBe(2)

    const row = (
      await db.pool.query<{ status: string; score: number | null; comment: string | null }>(
        'SELECT status, score, comment FROM performances WHERE id = $1',
        [perfId],
      )
    ).rows[0]

    expect(row).toEqual({
      status: 'scored',
      score: 83,
      comment: '재채점에 성공했어요.',
    })
  })

  it('enforces timeout, frees concurrency slot, and discards late results when scorer ignores AbortSignal', async () => {
    const seeded = await seedGame(db, ['민수', '지영', '현우'])
    const perf1Id = await insertPerformance(db, {
      gameId: seeded.gameId,
      playerId: seeded.playerIds[0]!,
      roundNo: 1,
      status: 'pending',
    })
    const perf2Id = await insertPerformance(db, {
      gameId: seeded.gameId,
      playerId: seeded.playerIds[0]!,
      roundNo: 2,
      status: 'pending',
    })
    const perf3Id = await insertPerformance(db, {
      gameId: seeded.gameId,
      playerId: seeded.playerIds[0]!,
      roundNo: 3,
      status: 'pending',
    })

    const unhandledRejections: unknown[] = []
    const onUnhandledRejection = (reason: unknown): void => {
      unhandledRejections.push(reason)
    }
    process.on('unhandledRejection', onUnhandledRejection)

    try {
      let perf1Attempts = 0
      const scorer = new MockScorer({
        handler: (input) => {
          if (input.videoPath.includes(perf1Id)) {
            perf1Attempts += 1
            return new Promise((resolve) => {
              setTimeout(() => {
                resolve({
                  face: 10,
                  voice: 10,
                  acting: 10,
                  comment: '늦게 도착한 채점 결과예요.',
                  model: 'mock-v1',
                  promptVersion: 'v1',
                })
              }, 200)
            })
          }
          if (input.videoPath.includes(perf3Id)) {
            return new Promise((_resolve, reject) => {
              setTimeout(() => {
                reject(new Error('late hung rejection'))
              }, 100)
            })
          }
          return Promise.resolve({
            face: 8,
            voice: 7,
            acting: 9,
            comment: '빠르게 채점된 연기예요.',
            model: 'mock-v1',
            promptVersion: 'v1',
          })
        },
      })

      const queue = new ScoringQueue({
        pool: db.pool,
        storage,
        scorer,
        maxConcurrency: 1,
        timeoutMs: 40,
        maxRetries: 1,
      })

      queue.enqueue(perf1Id, seeded.gameId)
      queue.enqueue(perf2Id, seeded.gameId)
      await queue.waitForIdle()

      expect(perf1Attempts).toBe(2)

      const immediateRows = (
        await db.pool.query<{
          id: string
          status: string
          face_score: number | null
          voice_score: number | null
          acting_score: number | null
          score: number | null
        }>(
          `SELECT id, status, face_score, voice_score, acting_score, score
           FROM performances
           WHERE id = ANY($1::uuid[])`,
          [[perf1Id, perf2Id]],
        )
      ).rows
      const immediateById = new Map(immediateRows.map((r) => [r.id, r]))

      expect(immediateById.get(perf1Id)).toEqual({
        id: perf1Id,
        status: 'failed',
        face_score: null,
        voice_score: null,
        acting_score: null,
        score: null,
      })
      expect(immediateById.get(perf2Id)).toEqual({
        id: perf2Id,
        status: 'scored',
        face_score: 40,
        voice_score: 21,
        acting_score: 18,
        score: 79,
      })

      queue.enqueue(perf3Id, seeded.gameId)
      await queue.waitForIdle()

      await new Promise((resolve) => setTimeout(resolve, 250))

      const afterRow = (
        await db.pool.query<{
          status: string
          face_score: number | null
          voice_score: number | null
          acting_score: number | null
          score: number | null
        }>(
          `SELECT status, face_score, voice_score, acting_score, score
           FROM performances
           WHERE id = $1`,
          [perf1Id],
        )
      ).rows[0]

      expect(afterRow).toEqual({
        status: 'failed',
        face_score: null,
        voice_score: null,
        acting_score: null,
        score: null,
      })
      expect(unhandledRejections).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandledRejection)
    }
  })
})
