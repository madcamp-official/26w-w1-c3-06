import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  createGameRequestSchema,
  FAILED_RECORDING_COMMENT,
  performanceResponseSchema,
} from '../src/contracts.js'
import { runMigrations } from '../src/db/migrate.js'
import { createTestDatabase, type TestDatabase } from './helpers/pg.js'

const VALID_EMOTIONS = ['기쁨', '분노', '슬픔', '놀람'] as const

async function insertDevice(db: TestDatabase, seed: string): Promise<string> {
  const tokenHash = seed.repeat(64).slice(0, 64)
  const result = await db.pool.query<{ id: string }>(
    'INSERT INTO devices (token_hash) VALUES ($1) RETURNING id',
    [tokenHash],
  )
  const row = result.rows[0]
  if (!row) {
    throw new Error('Failed to insert device')
  }
  return row.id
}

async function insertGame(
  db: TestDatabase,
  deviceId: string,
  overrides: {
    id?: string
    line?: string
    emotions?: readonly (string | null)[]
    playerCount?: number
    status?: string
    scorer?: string
    consentVersion?: string
    completedAt?: Date | null
  } = {},
): Promise<string> {
  const id = overrides.id ?? randomUUID()
  await db.pool.query(
    `
      INSERT INTO games (
        id, device_id, line, emotions, player_count, status, scorer, consent_version, completed_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
    `,
    [
      id,
      deviceId,
      overrides.line ?? '너 지금 나한테 뭐라고 했어?',
      overrides.emotions ?? [...VALID_EMOTIONS],
      overrides.playerCount ?? 3,
      overrides.status ?? 'playing',
      overrides.scorer ?? 'mock',
      overrides.consentVersion ?? 'v1',
      overrides.completedAt ?? null,
    ],
  )
  return id
}

async function insertPlayer(
  db: TestDatabase,
  gameId: string,
  overrides: {
    id?: string
    position?: number
    name?: string
    totalScore?: number | null
    finalRank?: number | null
  } = {},
): Promise<string> {
  const id = overrides.id ?? randomUUID()
  await db.pool.query(
    `
      INSERT INTO players (id, game_id, position, name, total_score, final_rank)
      VALUES ($1, $2, $3, $4, $5, $6)
    `,
    [
      id,
      gameId,
      overrides.position ?? 0,
      overrides.name ?? '배우1',
      overrides.totalScore ?? null,
      overrides.finalRank ?? null,
    ],
  )
  return id
}

describe('PostgreSQL migrations and schema constraints', () => {
  let db: TestDatabase

  beforeAll(async () => {
    db = await createTestDatabase({ migrate: false })
  }, 30_000)

  afterAll(async () => {
    await db.close()
  })

  it('applies migrations idempotently and handles concurrent runners safely', async () => {
    const first = await runMigrations(db.pool)
    expect(first).toEqual(['001_initial.sql', '002_allow_two_players.sql'])

    const second = await runMigrations(db.pool)
    expect(second).toEqual([])

    const concurrent = await Promise.all([runMigrations(db.pool), runMigrations(db.pool)])
    expect(concurrent).toEqual([[], []])
  })

  it('enforces game constraints on emotions, player_count, line, and completion state', async () => {
    const deviceId = await insertDevice(db, 'a')

    await expect(
      insertGame(db, deviceId, { emotions: ['기쁨', '기쁨', '슬픔', '놀람'] }),
    ).rejects.toMatchObject({ code: '23514' })

    await expect(
      insertGame(db, deviceId, { emotions: ['기쁨', '분노', '슬픔'] }),
    ).rejects.toMatchObject({ code: '23514' })

    await expect(
      insertGame(db, deviceId, { emotions: ['기쁨', '분노', '슬픔', '놀람', '공포'] }),
    ).rejects.toMatchObject({ code: '23514' })

    await expect(
      insertGame(db, deviceId, { emotions: [' 기쁨 ', '분노', '슬픔', '놀람'] }),
    ).rejects.toMatchObject({ code: '23514' })

    await expect(
      insertGame(db, deviceId, { emotions: [null, '분노', '슬픔', '놀람'] }),
    ).rejects.toMatchObject({ code: '23514' })

    await expect(insertGame(db, deviceId, { playerCount: 1 })).rejects.toMatchObject({
      code: '23514',
    })

    await expect(insertGame(db, deviceId, { playerCount: 5 })).rejects.toMatchObject({
      code: '23514',
    })

    const twoPlayerGameId = await insertGame(db, deviceId, { playerCount: 2 })
    expect(twoPlayerGameId).toBeTruthy()

    await expect(insertGame(db, deviceId, { line: ' 공백 ' })).rejects.toMatchObject({
      code: '23514',
    })

    await expect(
      insertGame(db, deviceId, { status: 'playing', completedAt: new Date() }),
    ).rejects.toMatchObject({ code: '23514' })

    await expect(
      insertGame(db, deviceId, { status: 'completed', completedAt: null }),
    ).rejects.toMatchObject({ code: '23514' })

    const validGameId = await insertGame(db, deviceId, { playerCount: 4 })
    expect(validGameId).toBeTruthy()
  })

  it('enforces player constraints while allowing duplicate names within a game', async () => {
    const deviceId = await insertDevice(db, 'b')
    const gameId = await insertGame(db, deviceId, { playerCount: 3 })

    await expect(
      insertPlayer(db, gameId, { position: 0, name: '가'.repeat(17) }),
    ).rejects.toMatchObject({ code: '23514' })

    await expect(
      insertPlayer(db, gameId, { position: 0, name: ' 민수 ' }),
    ).rejects.toMatchObject({ code: '23514' })

    await expect(
      insertPlayer(db, gameId, { position: 0, name: '민수', totalScore: 300, finalRank: null }),
    ).rejects.toMatchObject({ code: '23514' })

    const firstId = await insertPlayer(db, gameId, { position: 0, name: '민수' })
    const secondId = await insertPlayer(db, gameId, { position: 1, name: '민수' })
    expect(firstId).not.toBe(secondId)

    await expect(
      insertPlayer(db, gameId, { position: 1, name: '지영' }),
    ).rejects.toMatchObject({ code: '23505' })
  })

  it('enforces performance constraints and computes generated score accurately', async () => {
    const deviceId = await insertDevice(db, 'c')
    const gameId = await insertGame(db, deviceId, { playerCount: 3 })
    const playerId = await insertPlayer(db, gameId, { position: 0, name: '지민' })

    await expect(
      db.pool.query(
        `
          INSERT INTO performances (player_id, round_no, status)
          VALUES ($1, 1, 'pending')
        `,
        [playerId],
      ),
    ).rejects.toMatchObject({ code: '23514' })

    await expect(
      db.pool.query(
        `
          INSERT INTO performances (
            player_id, round_no, status, face_score, voice_score, acting_score, comment, scored_at
          ) VALUES ($1, 1, 'scored', 51, 20, 15, '좋아요', now())
        `,
        [playerId],
      ),
    ).rejects.toMatchObject({ code: '23514' })

    await expect(
      db.pool.query(
        `
          INSERT INTO performances (
            player_id, round_no, status, face_score, voice_score, acting_score, comment, scored_at
          ) VALUES ($1, 1, 'scored', 40, 31, 15, '좋아요', now())
        `,
        [playerId],
      ),
    ).rejects.toMatchObject({ code: '23514' })

    await expect(
      db.pool.query(
        `
          INSERT INTO performances (
            player_id, round_no, status, face_score, voice_score, acting_score, comment, scored_at
          ) VALUES ($1, 1, 'scored', 40, 20, 21, '좋아요', now())
        `,
        [playerId],
      ),
    ).rejects.toMatchObject({ code: '23514' })

    await expect(
      db.pool.query(
        `
          INSERT INTO performances (
            player_id, round_no, status, face_score, voice_score, acting_score, scored_at
          ) VALUES ($1, 1, 'scored', 40, 20, 15, now())
        `,
        [playerId],
      ),
    ).rejects.toMatchObject({ code: '23514' })

    await expect(
      db.pool.query(
        `
          INSERT INTO performances (
            player_id, round_no, status, voice_score, acting_score, comment, scored_at
          ) VALUES ($1, 1, 'scored', 20, 15, '좋아요', now())
        `,
        [playerId],
      ),
    ).rejects.toMatchObject({ code: '23514' })

    await expect(
      db.pool.query(
        `
          INSERT INTO performances (
            player_id, round_no, status, video_path
          ) VALUES ($1, 1, 'pending', 'g/p/1.webm')
        `,
        [playerId],
      ),
    ).rejects.toMatchObject({ code: '23514' })

    await expect(
      db.pool.query(
        `
          INSERT INTO performances (
            player_id, round_no, status, face_score, voice_score, acting_score, comment, scored_at
          ) VALUES ($1, 1, 'scored', 40, 20, 15, $2, now())
        `,
        [playerId, '가'.repeat(36)],
      ),
    ).rejects.toMatchObject({ code: '23514' })

    await expect(
      db.pool.query(
        `
          INSERT INTO performances (
            player_id, round_no, status, face_score, video_path, video_mime
          ) VALUES ($1, 1, 'pending', 10, 'g/p/1.webm', 'video/webm')
        `,
        [playerId],
      ),
    ).rejects.toMatchObject({ code: '23514' })

    const scored = await db.pool.query<{ score: number }>(
      `
        INSERT INTO performances (
          player_id, round_no, status, face_score, voice_score, acting_score, comment,
          video_path, video_mime, scored_at
        ) VALUES ($1, 1, 'scored', 42, 25, 18, '눈빛이 살아있어요!', 'g/p/1.webm', 'video/webm', now())
        RETURNING score
      `,
      [playerId],
    )
    expect(scored.rows[0]?.score).toBe(85)

    await expect(
      db.pool.query(
        `
          INSERT INTO performances (
            player_id, round_no, status, video_path, video_mime
          ) VALUES ($1, 1, 'pending', 'g/p/1-dup.webm', 'video/webm')
        `,
        [playerId],
      ),
    ).rejects.toMatchObject({ code: '23505' })

    const failed = await db.pool.query<{ score: number | null; comment: string | null }>(
      `
        INSERT INTO performances (player_id, round_no, status, comment)
        VALUES ($1, 2, 'failed', $2)
        RETURNING score, comment
      `,
      [playerId, FAILED_RECORDING_COMMENT],
    )
    expect(failed.rows[0]).toEqual({
      score: null,
      comment: FAILED_RECORDING_COMMENT,
    })
  })

  it('produces RFC 4122 UUIDs from PostgreSQL gen_random_uuid() that satisfy Zod v4 schemas', async () => {
    const res = await db.pool.query<{ id: string }>(
      'SELECT gen_random_uuid()::text AS id FROM generate_series(1, 5)',
    )
    const ids = res.rows.map((row) => row.id)
    expect(ids).toHaveLength(5)

    const gameParse = createGameRequestSchema.safeParse({
      id: ids[0],
      line: '대사',
      emotions: ['분노', '기쁨', '슬픔', '놀람'],
      players: [
        { id: ids[1], name: '수빈' },
        { id: ids[2], name: '정우' },
        { id: ids[3], name: '민수' },
      ],
      consentVersion: 'v1',
    })
    expect(gameParse.success).toBe(true)

    const perfParse = performanceResponseSchema.safeParse({
      id: ids[4],
      playerId: ids[1],
      roundNo: 1,
      status: 'pending',
      faceScore: null,
      voiceScore: null,
      actingScore: null,
      score: null,
      comment: null,
      hasVideo: true,
      hasThumbnail: false,
      model: null,
      promptVersion: null,
      scoringDurationMs: null,
      createdAt: '2026-04-16T06:21:05.000Z',
      scoredAt: null,
    })
    expect(perfParse.success).toBe(true)
  })
})
