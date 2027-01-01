import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import type { FastifyRequest } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { generateDeviceToken, hashDeviceToken } from '../src/auth.js'
import { resolveClientIp } from '../src/routes/context.js'
import { startServer } from '../src/server.js'
import {
  authHeaders,
  buildMultipartPayload,
  createTestApp,
  listTempFiles,
  makeCreateGameBody,
  makeJpegPayload,
  makeWebmPayload,
  registerDevice,
  TEST_MEDIA_SECRET,
  type TestAppContext,
} from './helpers/api.js'
import { createTestDatabase, type TestDatabase } from './helpers/pg.js'

async function waitForCondition(
  predicate: () => Promise<boolean>,
  timeoutMs = 3000,
  intervalMs = 25,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) {
      return true
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
  return predicate()
}

async function sendAbortedMultipartUpload(options: {
  readonly baseUrl: string
  readonly path: string
  readonly token: string
  readonly mediaDir: string
}): Promise<void> {
  const target = new URL(options.path, options.baseUrl)
  const boundary = `----AbortedBoundary${randomUUID().replace(/-/g, '')}`
  const thumbPayload = makeJpegPayload(2048)
  const partialVideo = makeWebmPayload(256 * 1024)

  const partialBody = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\n` +
        `Content-Disposition: form-data; name="thumbnail"; filename="thumb.jpg"\r\n` +
        `Content-Type: image/jpeg\r\n\r\n`,
      'utf8',
    ),
    thumbPayload,
    Buffer.from(
      `\r\n--${boundary}\r\n` +
        `Content-Disposition: form-data; name="video"; filename="clip.webm"\r\n` +
        `Content-Type: video/webm\r\n\r\n`,
      'utf8',
    ),
    partialVideo,
  ])

  const declaredLength = partialBody.length + 512 * 1024
  const headerBlock =
    `PUT ${target.pathname} HTTP/1.1\r\n` +
    `Host: ${target.host}\r\n` +
    `Authorization: Bearer ${options.token}\r\n` +
    `Content-Type: multipart/form-data; boundary=${boundary}\r\n` +
    `Content-Length: ${declaredLength}\r\n` +
    `Connection: close\r\n\r\n`

  await new Promise<void>((resolve, reject) => {
    const socket = net.connect(Number(target.port), target.hostname)
    socket.on('error', (err) => {
      const code = (err as NodeJS.ErrnoException).code
      if (code === 'ECONNRESET' || code === 'EPIPE') {
        resolve()
        return
      }
      reject(err)
    })
    socket.on('connect', () => {
      socket.write(headerBlock)
      socket.write(partialBody, () => {
        void (async () => {
          await waitForCondition(async () => (await listTempFiles(options.mediaDir)).length > 0, 1000)
          socket.destroy()
          resolve()
        })()
      })
    })
  })
}

describe('resolveClientIp', () => {
  function fakeRequest(ip: string, cfHeader?: string | string[]): FastifyRequest {
    return {
      ip,
      headers: cfHeader === undefined ? {} : { 'cf-connecting-ip': cfHeader },
    } as unknown as FastifyRequest
  }

  it('ignores CF-Connecting-IP when trustCfConnectingIp is false', () => {
    expect(resolveClientIp(fakeRequest('127.0.0.1', '198.51.100.10'), false)).toBe('127.0.0.1')
    expect(resolveClientIp(fakeRequest('127.0.0.1', '2001:db8::1'), false)).toBe('127.0.0.1')
  })

  it('accepts trimmed IPv4 and IPv6 CF-Connecting-IP when enabled and falls back on invalid values', () => {
    expect(resolveClientIp(fakeRequest('127.0.0.1', '198.51.100.10'), true)).toBe('198.51.100.10')
    expect(resolveClientIp(fakeRequest('127.0.0.1', '  2001:db8::42  '), true)).toBe('2001:db8::42')

    expect(resolveClientIp(fakeRequest('127.0.0.1', undefined), true)).toBe('127.0.0.1')
    expect(resolveClientIp(fakeRequest('127.0.0.1', ''), true)).toBe('127.0.0.1')
    expect(resolveClientIp(fakeRequest('127.0.0.1', '   '), true)).toBe('127.0.0.1')
    expect(resolveClientIp(fakeRequest('127.0.0.1', 'not-an-ip'), true)).toBe('127.0.0.1')
    expect(resolveClientIp(fakeRequest('127.0.0.1', '198.51.100.1, 198.51.100.2'), true)).toBe(
      '127.0.0.1',
    )
    expect(resolveClientIp(fakeRequest('127.0.0.1', ['198.51.100.1', '198.51.100.2']), true)).toBe(
      '127.0.0.1',
    )
  })
})

describe('deployment behavior: CF-Connecting-IP rate limiting and upload temp cleanup', () => {
  let db: TestDatabase

  beforeAll(async () => {
    db = await createTestDatabase()
  })

  afterAll(async () => {
    await db.close()
  })

  it('ignores spoofed CF-Connecting-IP across IP rate-limited endpoints when TRUST_CF_CONNECTING_IP is false', async () => {
    let ctx: TestAppContext | null = null
    try {
      ctx = await createTestApp({
        pool: db.pool,
        databaseUrl: db.databaseUrl,
        trustCfConnectingIp: false,
        rateLimits: {
          'devices:ip': { max: 2, windowMs: 60_000 },
          'games:ip': { max: 1, windowMs: 60_000 },
          'games:device': { max: 50, windowMs: 60_000 },
          'uploads:ip': { max: 2, windowMs: 60_000 },
          'uploads:device': { max: 50, windowMs: 60_000 },
          'rescore:ip': { max: 1, windowMs: 60_000 },
          'rescore:device': { max: 50, windowMs: 60_000 },
        },
      })

      const dev1 = await ctx.request({
        method: 'POST',
        url: '/api/devices',
        headers: { 'cf-connecting-ip': '198.51.100.1' },
      })
      expect(dev1.statusCode).toBe(201)
      const token = (dev1.json() as { token: string }).token

      const dev2 = await ctx.request({
        method: 'POST',
        url: '/api/devices',
        headers: { 'cf-connecting-ip': '198.51.100.2' },
      })
      expect(dev2.statusCode).toBe(201)

      const dev3 = await ctx.request({
        method: 'POST',
        url: '/api/devices',
        headers: { 'cf-connecting-ip': '198.51.100.3' },
      })
      expect(dev3.statusCode).toBe(429)
      expect((dev3.json() as { error: { code: string } }).error.code).toBe('RATE_LIMITED')

      const gameBody = makeCreateGameBody(3)
      const game1 = await ctx.request({
        method: 'POST',
        url: '/api/games',
        headers: { ...authHeaders(token), 'cf-connecting-ip': '198.51.100.11' },
        payload: gameBody,
      })
      expect(game1.statusCode).toBe(201)

      const game2 = await ctx.request({
        method: 'POST',
        url: '/api/games',
        headers: { ...authHeaders(token), 'cf-connecting-ip': '198.51.100.12' },
        payload: makeCreateGameBody(3),
      })
      expect(game2.statusCode).toBe(429)

      const playerId = gameBody.players[0]!.id
      const upload = buildMultipartPayload([
        {
          name: 'video',
          filename: 'clip.webm',
          contentType: 'video/webm',
          content: makeWebmPayload(),
        },
      ])
      const up1 = await ctx.request({
        method: 'PUT',
        url: `/api/games/${gameBody.id}/players/${playerId}/rounds/1`,
        headers: {
          ...authHeaders(token),
          'content-type': upload.contentType,
          'cf-connecting-ip': '198.51.100.21',
        },
        payload: upload.body,
      })
      expect(up1.statusCode).toBe(202)

      const miss2 = await ctx.request({
        method: 'PUT',
        url: `/api/games/${gameBody.id}/players/${playerId}/rounds/2/missing`,
        headers: { ...authHeaders(token), 'cf-connecting-ip': '198.51.100.22' },
      })
      expect(miss2.statusCode).toBe(200)

      const miss3 = await ctx.request({
        method: 'PUT',
        url: `/api/games/${gameBody.id}/players/${playerId}/rounds/3/missing`,
        headers: { ...authHeaders(token), 'cf-connecting-ip': '198.51.100.23' },
      })
      expect(miss3.statusCode).toBe(429)

      const rescore1 = await ctx.request({
        method: 'POST',
        url: `/api/games/${gameBody.id}/rescore`,
        headers: { ...authHeaders(token), 'cf-connecting-ip': '198.51.100.31' },
      })
      expect(rescore1.statusCode).toBe(200)

      const rescore2 = await ctx.request({
        method: 'POST',
        url: `/api/games/${gameBody.id}/rescore`,
        headers: { ...authHeaders(token), 'cf-connecting-ip': '198.51.100.32' },
      })
      expect(rescore2.statusCode).toBe(429)
    } finally {
      await ctx?.close()
    }
  })

  it('uses valid IPv4/IPv6 CF-Connecting-IP buckets and falls back to request.ip on invalid values when enabled', async () => {
    let ctx: TestAppContext | null = null
    try {
      ctx = await createTestApp({
        pool: db.pool,
        databaseUrl: db.databaseUrl,
        trustCfConnectingIp: true,
        rateLimits: {
          'devices:ip': { max: 2, windowMs: 60_000 },
          'games:ip': { max: 1, windowMs: 60_000 },
          'games:device': { max: 50, windowMs: 60_000 },
          'uploads:ip': { max: 1, windowMs: 60_000 },
          'uploads:device': { max: 50, windowMs: 60_000 },
          'rescore:ip': { max: 1, windowMs: 60_000 },
          'rescore:device': { max: 50, windowMs: 60_000 },
        },
      })

      const ipv4a1 = await ctx.request({
        method: 'POST',
        url: '/api/devices',
        headers: { 'cf-connecting-ip': '198.51.100.10' },
      })
      expect(ipv4a1.statusCode).toBe(201)
      const token = (ipv4a1.json() as { token: string }).token

      const ipv4a2 = await ctx.request({
        method: 'POST',
        url: '/api/devices',
        headers: { 'cf-connecting-ip': ' 198.51.100.10 ' },
      })
      expect(ipv4a2.statusCode).toBe(201)

      const ipv4a3 = await ctx.request({
        method: 'POST',
        url: '/api/devices',
        headers: { 'cf-connecting-ip': '198.51.100.10' },
      })
      expect(ipv4a3.statusCode).toBe(429)

      const ipv4b = await ctx.request({
        method: 'POST',
        url: '/api/devices',
        headers: { 'cf-connecting-ip': '198.51.100.11' },
      })
      expect(ipv4b.statusCode).toBe(201)

      const ipv6a1 = await ctx.request({
        method: 'POST',
        url: '/api/devices',
        headers: { 'cf-connecting-ip': '2001:db8::1' },
      })
      const ipv6a2 = await ctx.request({
        method: 'POST',
        url: '/api/devices',
        headers: { 'cf-connecting-ip': '2001:db8::1' },
      })
      const ipv6a3 = await ctx.request({
        method: 'POST',
        url: '/api/devices',
        headers: { 'cf-connecting-ip': '2001:db8::1' },
      })
      expect(ipv6a1.statusCode).toBe(201)
      expect(ipv6a2.statusCode).toBe(201)
      expect(ipv6a3.statusCode).toBe(429)

      const ipv6b = await ctx.request({
        method: 'POST',
        url: '/api/devices',
        headers: { 'cf-connecting-ip': '2001:db8::2' },
      })
      expect(ipv6b.statusCode).toBe(201)

      const invalid1 = await ctx.request({
        method: 'POST',
        url: '/api/devices',
        headers: { 'cf-connecting-ip': 'not-an-ip' },
      })
      const invalid2 = await ctx.request({
        method: 'POST',
        url: '/api/devices',
        headers: { 'cf-connecting-ip': '198.51.100.1, 198.51.100.2' },
      })
      const invalid3 = await ctx.request({
        method: 'POST',
        url: '/api/devices',
        headers: { 'cf-connecting-ip': '' },
      })
      expect(invalid1.statusCode).toBe(201)
      expect(invalid2.statusCode).toBe(201)
      expect(invalid3.statusCode).toBe(429)

      const gameA = makeCreateGameBody(3)
      expect(
        (
          await ctx.request({
            method: 'POST',
            url: '/api/games',
            headers: { ...authHeaders(token), 'cf-connecting-ip': '203.0.113.1' },
            payload: gameA,
          })
        ).statusCode,
      ).toBe(201)
      expect(
        (
          await ctx.request({
            method: 'POST',
            url: '/api/games',
            headers: { ...authHeaders(token), 'cf-connecting-ip': '203.0.113.1' },
            payload: makeCreateGameBody(3),
          })
        ).statusCode,
      ).toBe(429)
      expect(
        (
          await ctx.request({
            method: 'POST',
            url: '/api/games',
            headers: { ...authHeaders(token), 'cf-connecting-ip': '2001:db8::10' },
            payload: makeCreateGameBody(3),
          })
        ).statusCode,
      ).toBe(201)

      const playerId = gameA.players[0]!.id
      const upload = buildMultipartPayload([
        {
          name: 'video',
          filename: 'clip.webm',
          contentType: 'video/webm',
          content: makeWebmPayload(),
        },
      ])
      expect(
        (
          await ctx.request({
            method: 'PUT',
            url: `/api/games/${gameA.id}/players/${playerId}/rounds/1`,
            headers: {
              ...authHeaders(token),
              'content-type': upload.contentType,
              'cf-connecting-ip': '203.0.113.20',
            },
            payload: upload.body,
          })
        ).statusCode,
      ).toBe(202)
      expect(
        (
          await ctx.request({
            method: 'PUT',
            url: `/api/games/${gameA.id}/players/${playerId}/rounds/2/missing`,
            headers: { ...authHeaders(token), 'cf-connecting-ip': '203.0.113.20' },
          })
        ).statusCode,
      ).toBe(429)
      expect(
        (
          await ctx.request({
            method: 'PUT',
            url: `/api/games/${gameA.id}/players/${playerId}/rounds/2/missing`,
            headers: { ...authHeaders(token), 'cf-connecting-ip': '2001:db8::20' },
          })
        ).statusCode,
      ).toBe(200)

      expect(
        (
          await ctx.request({
            method: 'POST',
            url: `/api/games/${gameA.id}/rescore`,
            headers: { ...authHeaders(token), 'cf-connecting-ip': '203.0.113.30' },
          })
        ).statusCode,
      ).toBe(200)
      expect(
        (
          await ctx.request({
            method: 'POST',
            url: `/api/games/${gameA.id}/rescore`,
            headers: { ...authHeaders(token), 'cf-connecting-ip': '203.0.113.30' },
          })
        ).statusCode,
      ).toBe(429)
      expect(
        (
          await ctx.request({
            method: 'POST',
            url: `/api/games/${gameA.id}/rescore`,
            headers: { ...authHeaders(token), 'cf-connecting-ip': '2001:db8::30' },
          })
        ).statusCode,
      ).toBe(200)
    } finally {
      await ctx?.close()
    }
  })

  it('cleans up temp files and leaves zero performance rows when an HTTP upload aborts mid-stream', async () => {
    let ctx: TestAppContext | null = null
    try {
      ctx = await createTestApp({
        pool: db.pool,
        databaseUrl: db.databaseUrl,
      })

      const token = await registerDevice(ctx)
      const gameBody = makeCreateGameBody(3)
      const created = await ctx.request({
        method: 'POST',
        url: '/api/games',
        headers: authHeaders(token),
        payload: gameBody,
      })
      expect(created.statusCode).toBe(201)

      const playerId = gameBody.players[0]!.id
      const uploadPath = `/api/games/${gameBody.id}/players/${playerId}/rounds/1`

      await sendAbortedMultipartUpload({
        baseUrl: ctx.baseUrl,
        path: uploadPath,
        token,
        mediaDir: ctx.mediaDir,
      })

      const cleaned = await waitForCondition(
        async () => (await listTempFiles(ctx!.mediaDir)).length === 0,
        3000,
      )
      expect(cleaned).toBe(true)
      expect(await listTempFiles(ctx.mediaDir)).toEqual([])

      const perfRows = await db.pool.query<{ id: string }>(
        `SELECT pf.id
         FROM performances pf
         JOIN players pl ON pl.id = pf.player_id
         WHERE pl.game_id = $1`,
        [gameBody.id],
      )
      expect(perfRows.rows).toEqual([])

      const validUpload = buildMultipartPayload([
        {
          name: 'video',
          filename: 'clip.webm',
          contentType: 'video/webm',
          content: makeWebmPayload(),
        },
      ])
      const retryRes = await ctx.request({
        method: 'PUT',
        url: uploadPath,
        headers: { ...authHeaders(token), 'content-type': validUpload.contentType },
        payload: validUpload.body,
      })
      expect(retryRes.statusCode).toBe(202)
      expect(await listTempFiles(ctx.mediaDir)).toEqual([])
    } finally {
      await ctx?.close()
    }
  })

  it('cleans stale temp files on server startup while preserving committed game media', async () => {
    const mediaDir = await mkdtemp(path.join(os.tmpdir(), 'actor-party-startup-media-'))
    let started: Awaited<ReturnType<typeof startServer>> | null = null

    try {
      const deviceRes = await db.pool.query<{ id: string }>(
        'INSERT INTO devices (token_hash) VALUES ($1) RETURNING id',
        [hashDeviceToken(generateDeviceToken())],
      )
      const deviceId = deviceRes.rows[0]!.id
      const gameId = randomUUID()
      await db.pool.query(
        `INSERT INTO games (id, device_id, line, emotions, player_count, status, scorer, consent_version)
         VALUES ($1, $2, $3, $4, 3, 'playing', 'mock', 'v1')`,
        [gameId, deviceId, '우리 지금 떠나야 해.', ['분노', '기쁨', '슬픔', '놀람']],
      )

      const perfId = randomUUID()
      const committedDir = path.join(mediaDir, 'games', gameId)
      const committedFile = path.join(committedDir, `${perfId}.webm`)
      const committedPayload = makeWebmPayload(128)
      await mkdir(committedDir, { recursive: true })
      await writeFile(committedFile, committedPayload)

      const tmpDir = path.join(mediaDir, '.tmp')
      await mkdir(path.join(tmpDir, 'orphaned-subdir'), { recursive: true })
      await writeFile(path.join(tmpDir, 'crashed-1.part'), Buffer.from('half-uploaded-1'))
      await writeFile(path.join(tmpDir, 'crashed-2.part'), Buffer.from('half-uploaded-2'))
      await writeFile(path.join(tmpDir, 'orphaned-subdir', 'leftover.part'), Buffer.from('nested'))

      started = await startServer({
        env: {
          DATABASE_URL: db.databaseUrl,
          HOST: '127.0.0.1',
          PORT: '0',
          MEDIA_DIR: mediaDir,
          MEDIA_URL_SECRET: TEST_MEDIA_SECRET,
          SCORER: 'mock',
        },
        logger: false,
      })

      expect(await listTempFiles(mediaDir)).toEqual([])
      const preserved = await readFile(committedFile)
      expect(preserved.equals(committedPayload)).toBe(true)

      const healthRes = await fetch(`${started.address}/api/health`)
      expect(healthRes.status).toBe(200)
      expect(await healthRes.json()).toEqual({ status: 'ok', db: 'ok' })
    } finally {
      await started?.close()
      await rm(mediaDir, { recursive: true, force: true })
    }
  })

  it('removes orphaned game media directories on server startup while preserving existing games and non-UUID entries', async () => {
    const mediaDir = await mkdtemp(path.join(os.tmpdir(), 'actor-party-startup-orphans-'))
    let started: Awaited<ReturnType<typeof startServer>> | null = null

    try {
      const deviceRes = await db.pool.query<{ id: string }>(
        'INSERT INTO devices (token_hash) VALUES ($1) RETURNING id',
        [hashDeviceToken(generateDeviceToken())],
      )
      const deviceId = deviceRes.rows[0]!.id
      const realGameId = randomUUID()
      const orphanGameId = randomUUID()
      await db.pool.query(
        `INSERT INTO games (id, device_id, line, emotions, player_count, status, scorer, consent_version)
         VALUES ($1, $2, $3, $4, 3, 'playing', 'mock', 'v1')`,
        [realGameId, deviceId, '지금 당장 결정해야 해.', ['분노', '기쁨', '슬픔', '놀람']],
      )

      const gamesDir = path.join(mediaDir, 'games')
      const realFile = path.join(gamesDir, realGameId, `${randomUUID()}.webm`)
      const realPayload = makeWebmPayload(128)
      await mkdir(path.dirname(realFile), { recursive: true })
      await writeFile(realFile, realPayload)

      const orphanDir = path.join(gamesDir, orphanGameId)
      await mkdir(orphanDir, { recursive: true })
      await writeFile(path.join(orphanDir, `${randomUUID()}.webm`), makeWebmPayload(64))

      const nonUuidDir = path.join(gamesDir, 'manual-backup')
      const nonUuidNestedFile = path.join(nonUuidDir, 'note.txt')
      const nonUuidRootFile = path.join(gamesDir, '.keep')
      await mkdir(nonUuidDir, { recursive: true })
      await writeFile(nonUuidNestedFile, Buffer.from('keep-dir'))
      await writeFile(nonUuidRootFile, Buffer.from('keep-file'))

      started = await startServer({
        env: {
          DATABASE_URL: db.databaseUrl,
          HOST: '127.0.0.1',
          PORT: '0',
          MEDIA_DIR: mediaDir,
          MEDIA_URL_SECRET: TEST_MEDIA_SECRET,
          SCORER: 'mock',
        },
        logger: false,
      })

      await expect(stat(orphanDir)).rejects.toMatchObject({ code: 'ENOENT' })
      expect((await readFile(realFile)).equals(realPayload)).toBe(true)
      expect((await readFile(nonUuidNestedFile)).toString()).toBe('keep-dir')
      expect((await readFile(nonUuidRootFile)).toString()).toBe('keep-file')

      const healthRes = await fetch(`${started.address}/api/health`)
      expect(healthRes.status).toBe(200)
    } finally {
      await started?.close()
      await rm(mediaDir, { recursive: true, force: true })
    }
  })
})
