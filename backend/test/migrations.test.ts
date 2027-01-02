import { randomUUID } from 'node:crypto'
import { copyFile, mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  createGameRequestSchema,
  FAILED_RECORDING_COMMENT,
  performanceResponseSchema,
} from '../src/contracts.js'
import { runMigrations } from '../src/db/migrate.js'
import { createTestDatabase, type TestDatabase } from './helpers/pg.js'

const VALID_EMOTIONS = ['기쁨', '분노', '슬픔', '놀람'] as const
const MIGRATIONS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../migrations',
)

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
    expect(first).toEqual([
      '001_initial.sql',
      '002_allow_two_players.sql',
      '003_share_links_and_photos.sql',
      '004_allow_gif_shared_photos.sql',
      '005_add_shared_photo_video.sql',
    ])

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

  it('preserves completed 3-player and 4-player records when applying 002 on a 001-only DB', async () => {
    const upgradeDb = await createTestDatabase({ migrate: false })
    const only001Dir = await mkdtemp(path.join(os.tmpdir(), 'actor-party-mig-001-'))

    try {
      await copyFile(
        path.join(MIGRATIONS_DIR, '001_initial.sql'),
        path.join(only001Dir, '001_initial.sql'),
      )

      const initialApplied = await runMigrations(upgradeDb.pool, only001Dir)
      expect(initialApplied).toEqual(['001_initial.sql'])

      const deviceId = await insertDevice(upgradeDb, 'd')
      await expect(insertGame(upgradeDb, deviceId, { playerCount: 2 })).rejects.toMatchObject({
        code: '23514',
      })

      const seedCompletedGame = async (playerCount: 3 | 4, completedAt: Date) => {
        const gameId = await insertGame(upgradeDb, deviceId, {
          playerCount,
          status: 'completed',
          completedAt,
        })
        for (let pos = 0; pos < playerCount; pos++) {
          const totalScore = (10 - pos) * 32
          const playerId = await insertPlayer(upgradeDb, gameId, {
            position: pos,
            name: `배우${playerCount}_${pos + 1}`,
            totalScore,
            finalRank: pos + 1,
          })
          for (let round = 1; round <= 4; round++) {
            const face = 40 - pos * 4
            const voice = 24 - pos * 2
            const acting = 16 - pos * 2
            await upgradeDb.pool.query(
              `INSERT INTO performances (
                 player_id, round_no, status, face_score, voice_score, acting_score,
                 comment, video_path, video_mime, model, prompt_version, scoring_duration_ms, scored_at
               )
               VALUES ($1, $2, 'scored', $3, $4, $5, '기존 완료 기록이에요.', $6, 'video/webm', 'mock-v1', 'v1', 15, $7)`,
              [playerId, round, face, voice, acting, `games/${gameId}/${playerId}-${round}.webm`, completedAt],
            )
          }
        }
        return gameId
      }

      const game3Id = await seedCompletedGame(3, new Date('2026-04-16T01:00:00.000Z'))
      const game4Id = await seedCompletedGame(4, new Date('2026-04-16T02:00:00.000Z'))

      const beforeGames = (
        await upgradeDb.pool.query('SELECT * FROM games ORDER BY created_at ASC, id ASC')
      ).rows
      const beforePlayers = (
        await upgradeDb.pool.query('SELECT * FROM players ORDER BY game_id ASC, position ASC')
      ).rows
      const beforePerformances = (
        await upgradeDb.pool.query('SELECT * FROM performances ORDER BY player_id ASC, round_no ASC')
      ).rows
      expect(beforeGames).toHaveLength(2)
      expect(beforePlayers).toHaveLength(7)
      expect(beforePerformances).toHaveLength(28)

      const upgradeApplied = await runMigrations(upgradeDb.pool)
      expect(upgradeApplied).toEqual([
        '002_allow_two_players.sql',
        '003_share_links_and_photos.sql',
        '004_allow_gif_shared_photos.sql',
        '005_add_shared_photo_video.sql',
      ])

      const afterGames = (
        await upgradeDb.pool.query('SELECT * FROM games ORDER BY created_at ASC, id ASC')
      ).rows
      const afterPlayers = (
        await upgradeDb.pool.query('SELECT * FROM players ORDER BY game_id ASC, position ASC')
      ).rows
      const afterPerformances = (
        await upgradeDb.pool.query('SELECT * FROM performances ORDER BY player_id ASC, round_no ASC')
      ).rows

      expect(afterGames).toEqual(beforeGames)
      expect(afterPlayers).toEqual(beforePlayers)
      expect(afterPerformances).toEqual(beforePerformances)
      expect(afterGames.map((row: { id: string }) => row.id).sort()).toEqual(
        [game3Id, game4Id].sort(),
      )

      const game2Id = await insertGame(upgradeDb, deviceId, { playerCount: 2 })
      expect(game2Id).toBeTruthy()
      await expect(insertGame(upgradeDb, deviceId, { playerCount: 1 })).rejects.toMatchObject({
        code: '23514',
      })
      await expect(insertGame(upgradeDb, deviceId, { playerCount: 5 })).rejects.toMatchObject({
        code: '23514',
      })
    } finally {
      await rm(only001Dir, { recursive: true, force: true })
      await upgradeDb.close()
    }
  }, 30_000)

  it('fails loudly and rolls back 002 when games_player_count_check is missing', async () => {
    const brokenDb = await createTestDatabase({ migrate: false })
    const only001Dir = await mkdtemp(path.join(os.tmpdir(), 'actor-party-mig-missing-'))

    try {
      await copyFile(
        path.join(MIGRATIONS_DIR, '001_initial.sql'),
        path.join(only001Dir, '001_initial.sql'),
      )
      await runMigrations(brokenDb.pool, only001Dir)
      await brokenDb.pool.query('ALTER TABLE games DROP CONSTRAINT games_player_count_check')

      await expect(runMigrations(brokenDb.pool)).rejects.toMatchObject({
        code: '42704',
      })

      const applied = await brokenDb.pool.query<{ filename: string }>(
        'SELECT filename FROM schema_migrations ORDER BY filename ASC',
      )
      expect(applied.rows.map((row) => row.filename)).toEqual(['001_initial.sql'])
    } finally {
      await rm(only001Dir, { recursive: true, force: true })
      await brokenDb.close()
    }
  }, 30_000)

  it('enforces game_shares and shared_photos constraints and cascades on game deletion', async () => {
    const deviceId = await insertDevice(db, 'e')
    const gameAId = await insertGame(db, deviceId, { playerCount: 2 })
    const gameBId = await insertGame(db, deviceId, { playerCount: 2 })
    const validTokenA = 'A'.repeat(43)
    const validTokenB = 'B'.repeat(43)
    const validPhotoTokenA = 'C'.repeat(43)
    const validPhotoTokenB = 'D'.repeat(43)
    const shaA = '1'.repeat(64)
    const shaB = '2'.repeat(64)

    await expect(
      db.pool.query('INSERT INTO game_shares (game_id, token) VALUES ($1, $2)', [
        gameAId,
        'too-short',
      ]),
    ).rejects.toMatchObject({ code: '23514' })

    await expect(
      db.pool.query('INSERT INTO game_shares (game_id, token) VALUES ($1, $2)', [
        gameAId,
        `${'A'.repeat(42)}!`,
      ]),
    ).rejects.toMatchObject({ code: '23514' })

    await db.pool.query('INSERT INTO game_shares (game_id, token) VALUES ($1, $2)', [
      gameAId,
      validTokenA,
    ])

    await expect(
      db.pool.query('INSERT INTO game_shares (game_id, token) VALUES ($1, $2)', [
        gameAId,
        validTokenB,
      ]),
    ).rejects.toMatchObject({ code: '23505' })

    await expect(
      db.pool.query('INSERT INTO game_shares (game_id, token) VALUES ($1, $2)', [
        gameBId,
        validTokenA,
      ]),
    ).rejects.toMatchObject({ code: '23505' })

    await expect(
      db.pool.query(
        `INSERT INTO shared_photos (game_id, token, content_sha256, photo_path, photo_mime, byte_size)
         VALUES ($1, $2, $3, $4, 'image/png', 100)`,
        [gameAId, validPhotoTokenA, shaA, `games/${gameAId}/photos/p1.jpg`],
      ),
    ).rejects.toMatchObject({ code: '23514' })

    await expect(
      db.pool.query(
        `INSERT INTO shared_photos (game_id, token, content_sha256, photo_path, photo_mime, byte_size)
         VALUES ($1, $2, $3, $4, 'image/jpeg', 5242881)`,
        [gameAId, validPhotoTokenA, shaA, `games/${gameAId}/photos/p1.jpg`],
      ),
    ).rejects.toMatchObject({ code: '23514' })

    await expect(
      db.pool.query(
        `INSERT INTO shared_photos (game_id, token, content_sha256, photo_path, photo_mime, byte_size)
         VALUES ($1, $2, 'not-a-sha256', $3, 'image/jpeg', 100)`,
        [gameAId, validPhotoTokenA, `games/${gameAId}/photos/p1.jpg`],
      ),
    ).rejects.toMatchObject({ code: '23514' })

    await db.pool.query(
      `INSERT INTO shared_photos (game_id, token, content_sha256, photo_path, photo_mime, byte_size)
       VALUES ($1, $2, $3, $4, 'image/jpeg', 1024)`,
      [gameAId, validPhotoTokenA, shaA, `games/${gameAId}/photos/p1.jpg`],
    )

    await expect(
      db.pool.query(
        `INSERT INTO shared_photos (game_id, token, content_sha256, photo_path, photo_mime, byte_size)
         VALUES ($1, $2, $3, $4, 'image/jpeg', 1024)`,
        [gameAId, validPhotoTokenB, shaA, `games/${gameAId}/photos/p2.jpg`],
      ),
    ).rejects.toMatchObject({ code: '23505' })

    await db.pool.query(
      `INSERT INTO shared_photos (game_id, token, content_sha256, photo_path, photo_mime, byte_size)
       VALUES ($1, $2, $3, $4, 'image/jpeg', 2048)`,
      [gameAId, validPhotoTokenB, shaB, `games/${gameAId}/photos/p2.jpg`],
    )

    await db.pool.query('DELETE FROM games WHERE id = $1', [gameAId])

    const remainingShares = await db.pool.query('SELECT * FROM game_shares WHERE game_id = $1', [
      gameAId,
    ])
    const remainingPhotos = await db.pool.query('SELECT * FROM shared_photos WHERE game_id = $1', [
      gameAId,
    ])
    expect(remainingShares.rows).toEqual([])
    expect(remainingPhotos.rows).toEqual([])
  })

  it('preserves game data through 003 and existing JPEG photos through 004', async () => {
    const upgradeDb = await createTestDatabase({ migrate: false })
    const pre003Dir = await mkdtemp(path.join(os.tmpdir(), 'actor-party-mig-001-002-'))

    try {
      await copyFile(
        path.join(MIGRATIONS_DIR, '001_initial.sql'),
        path.join(pre003Dir, '001_initial.sql'),
      )
      await copyFile(
        path.join(MIGRATIONS_DIR, '002_allow_two_players.sql'),
        path.join(pre003Dir, '002_allow_two_players.sql'),
      )

      const initialApplied = await runMigrations(upgradeDb.pool, pre003Dir)
      expect(initialApplied).toEqual(['001_initial.sql', '002_allow_two_players.sql'])

      const deviceId = await insertDevice(upgradeDb, 'f')
      const gameId = await insertGame(upgradeDb, deviceId, {
        playerCount: 2,
        status: 'completed',
        completedAt: new Date('2026-04-16T03:00:00.000Z'),
      })
      const playerId = await insertPlayer(upgradeDb, gameId, {
        position: 0,
        name: '기존배우',
        totalScore: 320,
        finalRank: 1,
      })
      await upgradeDb.pool.query(
        `INSERT INTO performances (
           player_id, round_no, status, face_score, voice_score, acting_score,
           comment, video_path, video_mime, model, prompt_version, scoring_duration_ms, scored_at
         )
         VALUES ($1, 1, 'scored', 40, 24, 16, '기존 연기 기록', $2, 'video/webm', 'mock-v1', 'v1', 10, now())`,
        [playerId, `games/${gameId}/${playerId}-1.webm`],
      )

      const beforeGames = (await upgradeDb.pool.query('SELECT * FROM games ORDER BY id ASC')).rows
      const beforePlayers = (await upgradeDb.pool.query('SELECT * FROM players ORDER BY id ASC')).rows
      const beforePerformances = (
        await upgradeDb.pool.query('SELECT * FROM performances ORDER BY id ASC')
      ).rows

      await copyFile(
        path.join(MIGRATIONS_DIR, '003_share_links_and_photos.sql'),
        path.join(pre003Dir, '003_share_links_and_photos.sql'),
      )
      const applied003 = await runMigrations(upgradeDb.pool, pre003Dir)
      expect(applied003).toEqual(['003_share_links_and_photos.sql'])

      expect((await upgradeDb.pool.query('SELECT * FROM games ORDER BY id ASC')).rows).toEqual(
        beforeGames,
      )
      expect((await upgradeDb.pool.query('SELECT * FROM players ORDER BY id ASC')).rows).toEqual(
        beforePlayers,
      )
      expect(
        (await upgradeDb.pool.query('SELECT * FROM performances ORDER BY id ASC')).rows,
      ).toEqual(beforePerformances)

      const shareToken = 'E'.repeat(43)
      await upgradeDb.pool.query('INSERT INTO game_shares (game_id, token) VALUES ($1, $2)', [
        gameId,
        shareToken,
      ])
      const shareRes = await upgradeDb.pool.query<{ token: string }>(
        'SELECT token FROM game_shares WHERE game_id = $1',
        [gameId],
      )
      expect(shareRes.rows[0]?.token).toBe(shareToken)

      const insertPhoto = (mime: string, token: string, sha: string, extension: string) =>
        upgradeDb.pool.query(
          `INSERT INTO shared_photos (game_id, token, content_sha256, photo_path, photo_mime, byte_size)
           VALUES ($1, $2, $3, $4, $5, 1024)`,
          [gameId, token.repeat(43), sha.repeat(64), `games/${gameId}/photos/${token}.${extension}`, mime],
        )
      await insertPhoto('image/jpeg', 'J', '1', 'jpg')
      const beforePhotos = (await upgradeDb.pool.query('SELECT * FROM shared_photos')).rows
      await expect(insertPhoto('image/gif', 'G', '2', 'gif')).rejects.toMatchObject({ code: '23514' })

      await copyFile(
        path.join(MIGRATIONS_DIR, '004_allow_gif_shared_photos.sql'),
        path.join(pre003Dir, '004_allow_gif_shared_photos.sql'),
      )
      expect(await runMigrations(upgradeDb.pool, pre003Dir)).toEqual(['004_allow_gif_shared_photos.sql'])
      expect((await upgradeDb.pool.query('SELECT * FROM shared_photos')).rows).toEqual(beforePhotos)
      await insertPhoto('image/gif', 'G', '2', 'gif')
      await expect(insertPhoto('image/png', 'P', '3', 'png')).rejects.toMatchObject({ code: '23514' })
    } finally {
      await rm(pre003Dir, { recursive: true, force: true })
      await upgradeDb.close()
    }
  }, 30_000)

  it('preserves existing JPEG and GIF shares when applying 005 to a database migrated through 004', async () => {
    const upgradeDb = await createTestDatabase({ migrate: false })
    const through004 = await mkdtemp(path.join(os.tmpdir(), 'actor-party-mig-through-004-'))
    const existingMigrations = [
      '001_initial.sql',
      '002_allow_two_players.sql',
      '003_share_links_and_photos.sql',
      '004_allow_gif_shared_photos.sql',
    ]
    try {
      await Promise.all(existingMigrations.map(name => copyFile(path.join(MIGRATIONS_DIR, name), path.join(through004, name))))
      expect(await runMigrations(upgradeDb.pool, through004)).toEqual(existingMigrations)
      const deviceId = await insertDevice(upgradeDb, '9')
      const gameId = await insertGame(upgradeDb, deviceId, { playerCount: 2 })
      await upgradeDb.pool.query(
        `INSERT INTO shared_photos (game_id, token, content_sha256, photo_path, photo_mime, byte_size)
         VALUES ($1, $2, $3, 'games/photo.jpg', 'image/jpeg', 100),
                ($1, $4, $5, 'games/photo.gif', 'image/gif', 200)`,
        [gameId, 'J'.repeat(43), '1'.repeat(64), 'G'.repeat(43), '2'.repeat(64)],
      )
      const before = (await upgradeDb.pool.query('SELECT * FROM shared_photos ORDER BY photo_mime')).rows

      expect(await runMigrations(upgradeDb.pool)).toEqual(['005_add_shared_photo_video.sql'])
      expect((await upgradeDb.pool.query('SELECT * FROM shared_photos ORDER BY photo_mime')).rows).toEqual(
        before.map(row => ({ ...row, video_path: null, video_byte_size: null })),
      )
      const update = (size: number | null) => upgradeDb.pool.query(
        "UPDATE shared_photos SET video_path = 'games/photo.mp4', video_byte_size = $1 WHERE photo_mime = 'image/gif'",
        [size],
      )
      await expect(update(null)).rejects.toMatchObject({ code: '23514' })
      await expect(update(10 * 1024 * 1024 + 1)).rejects.toMatchObject({ code: '23514' })
      expect((await update(10 * 1024 * 1024)).rowCount).toBe(1)
    } finally {
      await rm(through004, { recursive: true, force: true })
      await upgradeDb.close()
    }
  }, 30_000)
})
