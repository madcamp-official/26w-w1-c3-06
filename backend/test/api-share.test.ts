import { randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import { Writable } from 'node:stream'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import {
  errorResponseSchema,
  gameDetailResponseSchema,
  performanceResponseSchema,
  sharedGameDetailResponseSchema,
  shareTokenResponseSchema,
} from '../src/contracts.js'
import { MAX_PHOTO_BYTES, MAX_VIDEO_BYTES } from '../src/media/validation.js'
import { generateShareToken, MAX_SHARED_PHOTOS_PER_GAME } from '../src/share.js'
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

function makeUniqueJpeg(seed: number, extraSize = 64): Buffer {
  const base = makeJpegPayload(extraSize)
  const tag = Buffer.from(`photo-seed-${seed}-${randomUUID()}`, 'utf8')
  return Buffer.concat([base, tag])
}

async function createGameWithMedia(
  ctx: TestAppContext,
  deviceToken: string,
  options: { readonly includeMissingRound?: boolean } = {},
) {
  const gameBody = makeCreateGameBody(2)
  const createRes = await ctx.request({
    method: 'POST',
    url: '/api/games',
    headers: authHeaders(deviceToken),
    payload: gameBody,
  })
  expect(createRes.statusCode).toBe(201)

  const videoBytes = makeWebmPayload(512)
  const mp = buildMultipartPayload([
    { name: 'video', filename: 'clip.webm', contentType: 'video/webm', content: videoBytes },
  ])
  const uploadRes = await ctx.request({
    method: 'PUT',
    url: `/api/games/${gameBody.id}/players/${gameBody.players[0]!.id}/rounds/1`,
    headers: { ...authHeaders(deviceToken), 'content-type': mp.contentType },
    payload: mp.body,
  })
  expect(uploadRes.statusCode).toBe(202)
  const videoPerf = performanceResponseSchema.parse(uploadRes.json())

  let missingPerfId: string | null = null
  if (options.includeMissingRound) {
    const missingRes = await ctx.request({
      method: 'PUT',
      url: `/api/games/${gameBody.id}/players/${gameBody.players[0]!.id}/rounds/2/missing`,
      headers: authHeaders(deviceToken),
    })
    expect(missingRes.statusCode).toBe(200)
    missingPerfId = performanceResponseSchema.parse(missingRes.json()).id
  }

  await ctx.scoringQueue.waitForIdle()
  return { gameBody, videoPerf, videoBytes, missingPerfId }
}

describe('Share API: game links, shared videos, shared photos, limits, and log redaction', () => {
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

  it('issues stable share tokens across repeat and concurrent requests and isolates other devices', async () => {
    ctx = await createTestApp({ pool: db.pool, databaseUrl: db.databaseUrl })
    const tokenA = await registerDevice(ctx)
    const tokenB = await registerDevice(ctx)
    const gameBody = makeCreateGameBody(2)

    expect(
      (
        await ctx.request({
          method: 'POST',
          url: '/api/games',
          headers: authHeaders(tokenA),
          payload: gameBody,
        })
      ).statusCode,
    ).toBe(201)

    const unauthShare = await ctx.request({
      method: 'POST',
      url: `/api/games/${gameBody.id}/share`,
    })
    expect(unauthShare.statusCode).toBe(401)

    const otherDeviceShare = await ctx.request({
      method: 'POST',
      url: `/api/games/${gameBody.id}/share`,
      headers: authHeaders(tokenB),
    })
    expect(otherDeviceShare.statusCode).toBe(404)
    expect(errorResponseSchema.parse(otherDeviceShare.json()).error.code).toBe('NOT_FOUND')

    const concurrentRes = await Promise.all(
      Array.from({ length: 6 }, () =>
        ctx!.request({
          method: 'POST',
          url: `/api/games/${gameBody.id}/share`,
          headers: authHeaders(tokenA),
        }),
      ),
    )

    const statusCodes = concurrentRes.map((res) => res.statusCode)
    expect(statusCodes.filter((code) => code === 201)).toHaveLength(1)
    expect(statusCodes.filter((code) => code === 200)).toHaveLength(5)

    const tokens = concurrentRes.map((res) => shareTokenResponseSchema.parse(res.json()).token)
    expect(new Set(tokens).size).toBe(1)

    const repeatRes = await ctx.request({
      method: 'POST',
      url: `/api/games/${gameBody.id}/share`,
      headers: authHeaders(tokenA),
    })
    expect(repeatRes.statusCode).toBe(200)
    expect(shareTokenResponseSchema.parse(repeatRes.json()).token).toBe(tokens[0])
  })

  it('serves unauthenticated shared game details with videoUrl, null for missing videos, Range 206 videos, and cross-game isolation', async () => {
    ctx = await createTestApp({ pool: db.pool, databaseUrl: db.databaseUrl })
    const deviceToken = await registerDevice(ctx)

    const gameA = await createGameWithMedia(ctx, deviceToken, { includeMissingRound: true })
    const gameB = await createGameWithMedia(ctx, deviceToken)
    const unsharedGame = await createGameWithMedia(ctx, deviceToken)

    const shareARes = await ctx.request({
      method: 'POST',
      url: `/api/games/${gameA.gameBody.id}/share`,
      headers: authHeaders(deviceToken),
    })
    expect(shareARes.statusCode).toBe(201)
    const shareTokenA = shareTokenResponseSchema.parse(shareARes.json()).token

    const shareBRes = await ctx.request({
      method: 'POST',
      url: `/api/games/${gameB.gameBody.id}/share`,
      headers: authHeaders(deviceToken),
    })
    expect(shareBRes.statusCode).toBe(201)
    const shareTokenB = shareTokenResponseSchema.parse(shareBRes.json()).token
    expect(shareTokenA).not.toBe(shareTokenB)

    const ownerDetailRes = await ctx.request({
      method: 'GET',
      url: `/api/games/${gameA.gameBody.id}`,
      headers: authHeaders(deviceToken),
    })
    expect(ownerDetailRes.statusCode).toBe(200)
    const ownerDetail = gameDetailResponseSchema.parse(ownerDetailRes.json())

    const sharedDetailRes = await ctx.request({
      method: 'GET',
      url: `/api/shared/games/${shareTokenA}`,
    })
    expect(sharedDetailRes.statusCode).toBe(200)
    expect(sharedDetailRes.headers['cache-control']).toBe('no-store')
    const rawSharedJson = sharedDetailRes.json() as Record<string, unknown>
    expect('deviceId' in rawSharedJson).toBe(false)
    expect('device_id' in rawSharedJson).toBe(false)
    const sharedDetail = sharedGameDetailResponseSchema.parse(rawSharedJson)

    expect(sharedDetail).toEqual({
      ...ownerDetail,
      players: ownerDetail.players.map((player) => ({
        ...player,
        performances: player.performances.map((perf) => ({
          ...perf,
          videoUrl: perf.hasVideo
            ? `/api/shared/games/${shareTokenA}/performances/${perf.id}/video`
            : null,
        })),
      })),
    })

    const sharedPerfs = sharedDetail.players[0]!.performances
    const withVideo = sharedPerfs.find((p) => p.id === gameA.videoPerf.id)!
    const withoutVideo = sharedPerfs.find((p) => p.id === gameA.missingPerfId)!
    expect(withVideo.videoUrl).toBe(
      `/api/shared/games/${shareTokenA}/performances/${gameA.videoPerf.id}/video`,
    )
    expect(withoutVideo.videoUrl).toBeNull()

    const fullVideoRes = await ctx.request({
      method: 'GET',
      url: withVideo.videoUrl!,
    })
    expect(fullVideoRes.statusCode).toBe(200)
    expect(fullVideoRes.headers['cache-control']).toBe('no-store')
    expect(fullVideoRes.headers['x-content-type-options']).toBe('nosniff')
    expect(fullVideoRes.headers['accept-ranges']).toBe('bytes')
    expect(fullVideoRes.headers['content-type']).toBe('video/webm')
    expect(fullVideoRes.rawPayload.equals(gameA.videoBytes)).toBe(true)

    const rangeVideoRes = await ctx.request({
      method: 'GET',
      url: withVideo.videoUrl!,
      headers: { range: 'bytes=10-49' },
    })
    expect(rangeVideoRes.statusCode).toBe(206)
    expect(rangeVideoRes.headers['cache-control']).toBe('no-store')
    expect(rangeVideoRes.headers['content-range']).toBe(`bytes 10-49/${gameA.videoBytes.length}`)
    expect(rangeVideoRes.headers['content-length']).toBe('40')
    expect(rangeVideoRes.rawPayload.equals(gameA.videoBytes.subarray(10, 50))).toBe(true)

    const badRangeRes = await ctx.request({
      method: 'GET',
      url: withVideo.videoUrl!,
      headers: { range: 'bytes=999999-' },
    })
    expect(badRangeRes.statusCode).toBe(416)
    expect(errorResponseSchema.parse(badRangeRes.json()).error.code).toBe('RANGE_NOT_SATISFIABLE')

    const missingVideoRes = await ctx.request({
      method: 'GET',
      url: `/api/shared/games/${shareTokenA}/performances/${gameA.missingPerfId}/video`,
    })
    expect(missingVideoRes.statusCode).toBe(404)

    const crossGameVideoRes = await ctx.request({
      method: 'GET',
      url: `/api/shared/games/${shareTokenA}/performances/${gameB.videoPerf.id}/video`,
    })
    expect(crossGameVideoRes.statusCode).toBe(404)

    const unsharedVideoRes = await ctx.request({
      method: 'GET',
      url: `/api/shared/games/${generateShareToken()}/performances/${unsharedGame.videoPerf.id}/video`,
    })
    expect(unsharedVideoRes.statusCode).toBe(404)

    for (const badToken of ['invalid', 'short', `${'a'.repeat(42)}!`, generateShareToken()]) {
      expect(
        (await ctx.request({ method: 'GET', url: `/api/shared/games/${badToken}` })).statusCode,
      ).toBe(404)
      expect(
        (
          await ctx.request({
            method: 'GET',
            url: `/api/shared/games/${badToken}/performances/${gameA.videoPerf.id}/video`,
          })
        ).statusCode,
      ).toBe(404)
      expect(
        (await ctx.request({ method: 'GET', url: `/api/shared/photos/${badToken}` })).statusCode,
      ).toBe(404)
    }
  })

  it('uploads JPEG photos, serves them unauthenticated, deduplicates by SHA-256, and enforces the 20-photo cap concurrently', async () => {
    ctx = await createTestApp({ pool: db.pool, databaseUrl: db.databaseUrl })
    const tokenA = await registerDevice(ctx)
    const tokenB = await registerDevice(ctx)
    const gameBody = makeCreateGameBody(2)

    expect(
      (
        await ctx.request({
          method: 'POST',
          url: '/api/games',
          headers: authHeaders(tokenA),
          payload: gameBody,
        })
      ).statusCode,
    ).toBe(201)

    const photo1Bytes = makeUniqueJpeg(1, 256)
    const upload1 = buildMultipartPayload([
      { name: 'photo', filename: 'photo.jpg', contentType: 'image/jpeg', content: photo1Bytes },
    ])

    const otherDevicePhoto = await ctx.request({
      method: 'POST',
      url: `/api/games/${gameBody.id}/photos`,
      headers: { ...authHeaders(tokenB), 'content-type': upload1.contentType },
      payload: upload1.body,
    })
    expect(otherDevicePhoto.statusCode).toBe(404)

    const unauthPhoto = await ctx.request({
      method: 'POST',
      url: `/api/games/${gameBody.id}/photos`,
      headers: { 'content-type': upload1.contentType },
      payload: upload1.body,
    })
    expect(unauthPhoto.statusCode).toBe(401)

    const jsonPhoto = await ctx.request({
      method: 'POST',
      url: `/api/games/${gameBody.id}/photos`,
      headers: authHeaders(tokenA),
      payload: { photo: 'not-multipart' },
    })
    expect(jsonPhoto.statusCode).toBe(415)

    const dupConcurrent = await Promise.all(
      Array.from({ length: 4 }, () =>
        ctx!.request({
          method: 'POST',
          url: `/api/games/${gameBody.id}/photos`,
          headers: { ...authHeaders(tokenA), 'content-type': upload1.contentType },
          payload: upload1.body,
        }),
      ),
    )
    expect(dupConcurrent.filter((r) => r.statusCode === 201)).toHaveLength(1)
    expect(dupConcurrent.filter((r) => r.statusCode === 200)).toHaveLength(3)
    const dupTokens = dupConcurrent.map((r) => shareTokenResponseSchema.parse(r.json()).token)
    expect(new Set(dupTokens).size).toBe(1)
    const photo1Token = dupTokens[0]!

    const fetchedPhoto = await ctx.request({
      method: 'GET',
      url: `/api/shared/photos/${photo1Token}`,
    })
    expect(fetchedPhoto.statusCode).toBe(200)
    expect(fetchedPhoto.headers['content-type']).toBe('image/jpeg')
    expect(fetchedPhoto.headers['x-content-type-options']).toBe('nosniff')
    expect(fetchedPhoto.headers['cache-control']).toBe('no-store')
    expect(fetchedPhoto.rawPayload.equals(photo1Bytes)).toBe(true)

    for (let i = 2; i <= MAX_SHARED_PHOTOS_PER_GAME - 2; i++) {
      const mp = buildMultipartPayload([
        {
          name: 'photo',
          filename: `p${i}.jpg`,
          contentType: 'image/jpeg',
          content: makeUniqueJpeg(i, 64),
        },
      ])
      const res = await ctx.request({
        method: 'POST',
        url: `/api/games/${gameBody.id}/photos`,
        headers: { ...authHeaders(tokenA), 'content-type': mp.contentType },
        payload: mp.body,
      })
      expect(res.statusCode).toBe(201)
    }

    const burstRes = await Promise.all(
      Array.from({ length: 6 }, (_, idx) => {
        const mp = buildMultipartPayload([
          {
            name: 'photo',
            filename: `burst-${idx}.jpg`,
            contentType: 'image/jpeg',
            content: makeUniqueJpeg(100 + idx, 64),
          },
        ])
        return ctx!.request({
          method: 'POST',
          url: `/api/games/${gameBody.id}/photos`,
          headers: { ...authHeaders(tokenA), 'content-type': mp.contentType },
          payload: mp.body,
        })
      }),
    )

    expect(burstRes.filter((r) => r.statusCode === 201)).toHaveLength(2)
    const conflicts = burstRes.filter((r) => r.statusCode === 409)
    expect(conflicts).toHaveLength(4)
    for (const conflict of conflicts) {
      expect(errorResponseSchema.parse(conflict.json()).error.code).toBe('CONFLICT')
    }

    const countRow = await db.pool.query<{ count: number }>(
      'SELECT COUNT(*)::int AS count FROM shared_photos WHERE game_id = $1',
      [gameBody.id],
    )
    expect(countRow.rows[0]?.count).toBe(MAX_SHARED_PHOTOS_PER_GAME)

    const dupAtCapRes = await ctx.request({
      method: 'POST',
      url: `/api/games/${gameBody.id}/photos`,
      headers: { ...authHeaders(tokenA), 'content-type': upload1.contentType },
      payload: upload1.body,
    })
    expect(dupAtCapRes.statusCode).toBe(200)
    expect(shareTokenResponseSchema.parse(dupAtCapRes.json()).token).toBe(photo1Token)
    expect(await listTempFiles(ctx.mediaDir)).toEqual([])
  })

  it('publishes GIF87a and GIF89a with GIF storage paths and anonymous responses', async () => {
    ctx = await createTestApp({ pool: db.pool, databaseUrl: db.databaseUrl })
    const token = await registerDevice(ctx)
    const game = makeCreateGameBody(2)
    const headers = authHeaders(token)
    expect((await ctx.request({ method: 'POST', url: '/api/games', headers, payload: game })).statusCode).toBe(201)

    for (const signature of ['GIF87a', 'GIF89a']) {
      const bytes = Buffer.from(`${signature}\x01\x00\x01\x00\x00\x00\x00;`, 'ascii')
      const mp = buildMultipartPayload([
        { name: 'photo', filename: 'photo.jpg', contentType: 'image/gif', content: bytes },
      ])
      const uploaded = await ctx.request({
        method: 'POST',
        url: `/api/games/${game.id}/photos`,
        headers: { ...headers, 'content-type': mp.contentType },
        payload: mp.body,
      })
      expect(uploaded.statusCode).toBe(201)
      const shareToken = shareTokenResponseSchema.parse(uploaded.json()).token
      const photo = await ctx.request({ method: 'GET', url: `/api/shared/photos/${shareToken}` })
      expect(photo.statusCode).toBe(200)
      expect(photo.headers['content-type']).toBe('image/gif')
      expect(photo.headers['x-content-type-options']).toBe('nosniff')
      expect(photo.rawPayload).toEqual(bytes)

      const stored = await db.pool.query('SELECT photo_path, photo_mime FROM shared_photos WHERE token = $1', [shareToken])
      expect(stored.rows[0]).toEqual({
        photo_path: expect.stringMatching(/^games\/.+\/photos\/.+\.gif$/),
        photo_mime: 'image/gif',
      })
    }
  })

  it('attaches an MP4 to an existing photo once, streams it by range, and deletes it with the game', async () => {
    ctx = await createTestApp({ pool: db.pool, databaseUrl: db.databaseUrl })
    const headers = authHeaders(await registerDevice(ctx))
    const game = makeCreateGameBody(2)
    expect((await ctx.request({ method: 'POST', url: '/api/games', headers, payload: game })).statusCode).toBe(201)

    const photo = { name: 'photo', filename: 'photo.gif', contentType: 'image/gif', content: Buffer.from('GIF89a\0photo') }
    const video = { name: 'video', filename: 'video.mp4', contentType: 'video/mp4', content: makeMp4Payload(128) }
    const otherVideo = { ...video, content: makeMp4Payload(256) }
    const publish = (...parts: Parameters<typeof buildMultipartPayload>[0]) => {
      const mp = buildMultipartPayload(parts)
      return ctx!.request({
        method: 'POST',
        url: `/api/games/${game.id}/photos`,
        headers: { ...headers, 'content-type': mp.contentType },
        payload: mp.body,
      })
    }
    const first = await publish(photo)
    expect(first.statusCode).toBe(201)
    const { token } = shareTokenResponseSchema.parse(first.json())
    const url = `/api/shared/photos/${token}/video`
    const missing = await ctx.request({ method: 'HEAD', url })
    expect(missing.statusCode).toBe(404)
    expect(missing.headers['cache-control']).toBe('no-store')

    const attached = await Promise.all([publish(video, photo), publish(photo, video)])
    for (const res of attached) {
      expect(res.statusCode).toBe(200)
      expect(res.json()).toEqual({ token })
    }
    expect((await publish(photo, otherVideo)).json()).toEqual({ token })
    const full = await ctx.request({ method: 'GET', url })
    expect(full.statusCode).toBe(200)
    expect(full.rawPayload).toEqual(video.content)
    expect(full.headers).toMatchObject({
      'content-type': 'video/mp4',
      'cache-control': 'no-store',
      'accept-ranges': 'bytes',
      'x-content-type-options': 'nosniff',
    })
    const head = await ctx.request({ method: 'HEAD', url })
    expect(head.statusCode).toBe(200)
    expect(head.headers['content-length']).toBe(String(video.content.length))
    expect(head.rawPayload.length).toBe(0)
    const range = await ctx.request({ method: 'GET', url, headers: { range: 'bytes=4-7' } })
    expect(range.statusCode).toBe(206)
    expect(range.headers['content-range']).toBe(`bytes 4-7/${video.content.length}`)
    expect(range.rawPayload.toString()).toBe('ftyp')
    expect((await ctx.request({ method: 'GET', url, headers: { range: 'bytes=9999-' } })).statusCode).toBe(416)

    const largestPhoto = Buffer.alloc(MAX_PHOTO_BYTES)
    photo.content.copy(largestPhoto)
    const largestVideo = makeMp4Payload(MAX_VIDEO_BYTES - makeMp4Payload(0).length)
    const maxUpload = [{ ...photo, content: largestPhoto }, { ...video, content: largestVideo }]
    expect(buildMultipartPayload(maxUpload).body.length).toBeLessThan(16_000_000)
    const second = await publish(...maxUpload)
    expect(second.statusCode).toBe(201)
    const secondToken = shareTokenResponseSchema.parse(second.json()).token
    const stored = await db.pool.query('SELECT video_path, video_byte_size FROM shared_photos WHERE token = $1', [token])
    const storedPath = path.join(ctx.mediaDir, stored.rows[0].video_path)
    expect(stored.rows[0]).toMatchObject({ video_path: expect.stringMatching(/^games\/.+\/photos\/.+\.mp4$/), video_byte_size: video.content.length })
    expect((await stat(storedPath)).size).toBe(video.content.length)
    expect(await listTempFiles(ctx.mediaDir)).toEqual([])

    expect((await ctx.request({ method: 'DELETE', url: `/api/games/${game.id}`, headers })).statusCode).toBe(204)
    expect((await ctx.request({ method: 'GET', url })).statusCode).toBe(404)
    expect((await ctx.request({ method: 'GET', url: `/api/shared/photos/${secondToken}/video` })).statusCode).toBe(404)
    await expect(stat(storedPath)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rejects missing photos, duplicate videos, invalid MP4 signatures and videos over 10 MiB', async () => {
    ctx = await createTestApp({ pool: db.pool, databaseUrl: db.databaseUrl })
    const headers = authHeaders(await registerDevice(ctx))
    const game = makeCreateGameBody(2)
    expect((await ctx.request({ method: 'POST', url: '/api/games', headers, payload: game })).statusCode).toBe(201)
    const photo = { name: 'photo', filename: 'photo.jpg', contentType: 'image/jpeg', content: makeJpegPayload() }
    const video = { name: 'video', filename: 'video.mp4', contentType: 'video/mp4', content: makeMp4Payload() }
    const cases = [
      { parts: [video], status: 400 },
      { parts: [video, video], status: 400 },
      { parts: [photo, { ...video, content: makeWebmPayload() }], status: 415 },
      { parts: [photo, { ...video, contentType: 'video/webm', content: makeWebmPayload() }], status: 415 },
      { parts: [photo, { ...video, content: makeMp4Payload(MAX_VIDEO_BYTES) }], status: 413 },
    ]
    for (const { parts, status } of cases) {
      const mp = buildMultipartPayload(parts)
      const result = await ctx.request({
        method: 'POST',
        url: `/api/games/${game.id}/photos`,
        headers: { ...headers, 'content-type': mp.contentType },
        payload: mp.body,
      })
      expect(result.statusCode).toBe(status)
    }
    const stored = await db.pool.query('SELECT id FROM shared_photos WHERE game_id = $1', [game.id])
    expect(stored.rows).toEqual([])
    expect(await listTempFiles(ctx.mediaDir)).toEqual([])
  })

  it('rejects unsupported types, spoofed signatures, empty files, wrong fields, and files over 5 MiB', async () => {
    ctx = await createTestApp({ pool: db.pool, databaseUrl: db.databaseUrl })
    const token = await registerDevice(ctx)
    const gameBody = makeCreateGameBody(2)

    expect(
      (
        await ctx.request({
          method: 'POST',
          url: '/api/games',
          headers: authHeaders(token),
          payload: gameBody,
        })
      ).statusCode,
    ).toBe(201)

    const badTypePayloads = [
      buildMultipartPayload([
        { name: 'photo', filename: 'p.png', contentType: 'image/png', content: makePngPayload() },
      ]),
      buildMultipartPayload([
        { name: 'photo', filename: 'p.webp', contentType: 'image/webp', content: makeWebpPayload() },
      ]),
      buildMultipartPayload([
        { name: 'photo', filename: 'fake.jpg', contentType: 'image/jpeg', content: makePngPayload() },
      ]),
      buildMultipartPayload([
        { name: 'photo', filename: 'fake.jpg', contentType: 'image/jpeg', content: makeWebpPayload() },
      ]),
      buildMultipartPayload([
        { name: 'photo', filename: 'fake.gif', contentType: 'image/gif', content: makeJpegPayload() },
      ]),
      buildMultipartPayload([
        { name: 'photo', filename: 'fake.gif', contentType: 'image/gif', content: Buffer.from('GIF89') },
      ]),
    ]
    for (const mp of badTypePayloads) {
      const res = await ctx.request({
        method: 'POST',
        url: `/api/games/${gameBody.id}/photos`,
        headers: { ...authHeaders(token), 'content-type': mp.contentType },
        payload: mp.body,
      })
      expect(res.statusCode).toBe(415)
      expect(errorResponseSchema.parse(res.json()).error.code).toBe('UNSUPPORTED_MEDIA_TYPE')
    }

    const emptyMp = buildMultipartPayload([
      { name: 'photo', filename: 'empty.jpg', contentType: 'image/jpeg', content: Buffer.alloc(0) },
    ])
    expect(
      (
        await ctx.request({
          method: 'POST',
          url: `/api/games/${gameBody.id}/photos`,
          headers: { ...authHeaders(token), 'content-type': emptyMp.contentType },
          payload: emptyMp.body,
        })
      ).statusCode,
    ).toBe(400)

    const wrongFieldMp = buildMultipartPayload([
      { name: 'image', filename: 'p.jpg', contentType: 'image/jpeg', content: makeJpegPayload() },
    ])
    expect(
      (
        await ctx.request({
          method: 'POST',
          url: `/api/games/${gameBody.id}/photos`,
          headers: { ...authHeaders(token), 'content-type': wrongFieldMp.contentType },
          payload: wrongFieldMp.body,
        })
      ).statusCode,
    ).toBe(400)

    const oversizeContent = Buffer.concat([
      makeJpegPayload(0),
      Buffer.alloc(MAX_PHOTO_BYTES + 1 - makeJpegPayload(0).length, 0x11),
    ])
    const oversizeMp = buildMultipartPayload([
      { name: 'photo', filename: 'big.jpg', contentType: 'image/jpeg', content: oversizeContent },
    ])
    const oversizeRes = await ctx.request({
      method: 'POST',
      url: `/api/games/${gameBody.id}/photos`,
      headers: { ...authHeaders(token), 'content-type': oversizeMp.contentType },
      payload: oversizeMp.body,
    })
    expect(oversizeRes.statusCode).toBe(413)
    expect(errorResponseSchema.parse(oversizeRes.json()).error.code).toBe('PAYLOAD_TOO_LARGE')

    expect(await listTempFiles(ctx.mediaDir)).toEqual([])
  })

  it('invalidates shared game, video, and photo and removes all files when a game is deleted (including mid-upload)', async () => {
    ctx = await createTestApp({ pool: db.pool, databaseUrl: db.databaseUrl })
    const token = await registerDevice(ctx)
    const { gameBody, videoPerf } = await createGameWithMedia(ctx, token)

    const shareRes = await ctx.request({
      method: 'POST',
      url: `/api/games/${gameBody.id}/share`,
      headers: authHeaders(token),
    })
    const shareToken = shareTokenResponseSchema.parse(shareRes.json()).token

    const photoMp = buildMultipartPayload([
      { name: 'photo', filename: 'p.jpg', contentType: 'image/jpeg', content: makeUniqueJpeg(50) },
    ])
    const photoRes = await ctx.request({
      method: 'POST',
      url: `/api/games/${gameBody.id}/photos`,
      headers: { ...authHeaders(token), 'content-type': photoMp.contentType },
      payload: photoMp.body,
    })
    expect(photoRes.statusCode).toBe(201)
    const photoToken = shareTokenResponseSchema.parse(photoRes.json()).token

    expect(
      (await ctx.request({ method: 'DELETE', url: `/api/games/${gameBody.id}`, headers: authHeaders(token) }))
        .statusCode,
    ).toBe(204)

    expect((await ctx.request({ method: 'GET', url: `/api/shared/games/${shareToken}` })).statusCode).toBe(404)
    expect(
      (
        await ctx.request({
          method: 'GET',
          url: `/api/shared/games/${shareToken}/performances/${videoPerf.id}/video`,
        })
      ).statusCode,
    ).toBe(404)
    expect((await ctx.request({ method: 'GET', url: `/api/shared/photos/${photoToken}` })).statusCode).toBe(404)

    await expect(stat(path.join(ctx.mediaDir, 'games', gameBody.id))).rejects.toMatchObject({
      code: 'ENOENT',
    })

    const raceGame = makeCreateGameBody(2)
    expect(
      (
        await ctx.request({
          method: 'POST',
          url: '/api/games',
          headers: authHeaders(token),
          payload: raceGame,
        })
      ).statusCode,
    ).toBe(201)

    const slowMp = buildMultipartPayload([
      {
        name: 'photo',
        filename: 'slow.jpg',
        contentType: 'image/jpeg',
        content: makeUniqueJpeg(99, 64 * 1024),
      },
    ])
    const splitPoint = Math.floor(slowMp.body.length / 2)

    const slowUploadResult = await new Promise<{ statusCode: number }>((resolve, reject) => {
      const target = new URL(`/api/games/${raceGame.id}/photos`, ctx!.baseUrl)
      const req = http.request(
        target,
        {
          method: 'POST',
          headers: {
            ...authHeaders(token),
            'content-type': slowMp.contentType,
            'content-length': String(slowMp.body.length),
          },
        },
        (res) => {
          res.resume()
          res.on('end', () => resolve({ statusCode: res.statusCode ?? 0 }))
        },
      )
      req.on('error', reject)
      req.write(slowMp.body.subarray(0, splitPoint), () => {
        void (async () => {
          try {
            const delRes = await ctx!.request({
              method: 'DELETE',
              url: `/api/games/${raceGame.id}`,
              headers: authHeaders(token),
            })
            expect(delRes.statusCode).toBe(204)
            req.end(slowMp.body.subarray(splitPoint))
          } catch (err) {
            req.destroy()
            reject(err)
          }
        })()
      })
    })

    expect(slowUploadResult.statusCode).toBe(404)
    await expect(stat(path.join(ctx.mediaDir, 'games', raceGame.id))).rejects.toMatchObject({
      code: 'ENOENT',
    })
    expect(await listTempFiles(ctx.mediaDir)).toEqual([])

    const concurrentRaceGame = makeCreateGameBody(2)
    expect(
      (
        await ctx.request({
          method: 'POST',
          url: '/api/games',
          headers: authHeaders(token),
          payload: concurrentRaceGame,
        })
      ).statusCode,
    ).toBe(201)

    const racePhotoMp = buildMultipartPayload([
      {
        name: 'photo',
        filename: 'race.jpg',
        contentType: 'image/jpeg',
        content: makeUniqueJpeg(101, 4096),
      },
    ])
    const [raceUploadRes, raceDeleteRes] = await Promise.all([
      ctx.request({
        method: 'POST',
        url: `/api/games/${concurrentRaceGame.id}/photos`,
        headers: { ...authHeaders(token), 'content-type': racePhotoMp.contentType },
        payload: racePhotoMp.body,
      }),
      ctx.request({
        method: 'DELETE',
        url: `/api/games/${concurrentRaceGame.id}`,
        headers: authHeaders(token),
      }),
    ])
    expect([201, 404]).toContain(raceUploadRes.statusCode)
    expect(raceDeleteRes.statusCode).toBe(204)
    await expect(
      stat(path.join(ctx.mediaDir, 'games', concurrentRaceGame.id)),
    ).rejects.toMatchObject({ code: 'ENOENT' })
    const remainingRacePhotos = await db.pool.query(
      'SELECT id FROM shared_photos WHERE game_id = $1',
      [concurrentRaceGame.id],
    )
    expect(remainingRacePhotos.rows).toEqual([])
    expect(await listTempFiles(ctx.mediaDir)).toEqual([])
  })

  it('enforces IP and device rate limits on share and photo write endpoints and redacts tokens in logs', async () => {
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
      trustCfConnectingIp: true,
      rateLimits: {
        'shares:ip': { max: 2, windowMs: 60_000 },
        'shares:device': { max: 10, windowMs: 60_000 },
        'photos:ip': { max: 10, windowMs: 60_000 },
        'photos:device': { max: 2, windowMs: 60_000 },
      },
      logger: {
        level: 'info',
        stream: logStream,
      },
    })

    const token = await registerDevice(ctx)
    const { gameBody, videoPerf } = await createGameWithMedia(ctx, token)

    const s1 = await ctx.request({
      method: 'POST',
      url: `/api/games/${gameBody.id}/share`,
      headers: { ...authHeaders(token), 'cf-connecting-ip': '203.0.113.50' },
    })
    expect(s1.statusCode).toBe(201)
    const shareToken = shareTokenResponseSchema.parse(s1.json()).token

    const s2 = await ctx.request({
      method: 'POST',
      url: `/api/games/${gameBody.id}/share`,
      headers: { ...authHeaders(token), 'cf-connecting-ip': '203.0.113.50' },
    })
    expect(s2.statusCode).toBe(200)

    const s3 = await ctx.request({
      method: 'POST',
      url: `/api/games/${gameBody.id}/share`,
      headers: { ...authHeaders(token), 'cf-connecting-ip': '203.0.113.50' },
    })
    expect(s3.statusCode).toBe(429)
    expect(Number(s3.headers['retry-after'])).toBeGreaterThanOrEqual(1)
    expect(errorResponseSchema.parse(s3.json()).error.code).toBe('RATE_LIMITED')

    const sOtherIp = await ctx.request({
      method: 'POST',
      url: `/api/games/${gameBody.id}/share`,
      headers: { ...authHeaders(token), 'cf-connecting-ip': '203.0.113.51' },
    })
    expect(sOtherIp.statusCode).toBe(200)

    const mp1 = buildMultipartPayload([
      { name: 'photo', filename: 'p1.jpg', contentType: 'image/jpeg', content: makeUniqueJpeg(201) },
      { name: 'video', filename: 'video.mp4', contentType: 'video/mp4', content: makeMp4Payload() },
    ])
    const mp2 = buildMultipartPayload([
      { name: 'photo', filename: 'p2.jpg', contentType: 'image/jpeg', content: makeUniqueJpeg(202) },
    ])
    const mp3 = buildMultipartPayload([
      { name: 'photo', filename: 'p3.jpg', contentType: 'image/jpeg', content: makeUniqueJpeg(203) },
    ])

    const p1 = await ctx.request({
      method: 'POST',
      url: `/api/games/${gameBody.id}/photos`,
      headers: { ...authHeaders(token), 'content-type': mp1.contentType },
      payload: mp1.body,
    })
    expect(p1.statusCode).toBe(201)
    const photoToken = shareTokenResponseSchema.parse(p1.json()).token

    const p2 = await ctx.request({
      method: 'POST',
      url: `/api/games/${gameBody.id}/photos`,
      headers: { ...authHeaders(token), 'content-type': mp2.contentType },
      payload: mp2.body,
    })
    expect(p2.statusCode).toBe(201)

    const p3 = await ctx.request({
      method: 'POST',
      url: `/api/games/${gameBody.id}/photos`,
      headers: { ...authHeaders(token), 'content-type': mp3.contentType },
      payload: mp3.body,
    })
    expect(p3.statusCode).toBe(429)
    expect(Number(p3.headers['retry-after'])).toBeGreaterThanOrEqual(1)
    expect(errorResponseSchema.parse(p3.json()).error.code).toBe('RATE_LIMITED')

    expect(
      (
        await ctx.request({
          method: 'GET',
          url: `/api/shared/games/${shareToken}`,
          headers: { referer: `https://actor.example.com/game/${shareToken}` },
        })
      ).statusCode,
    ).toBe(200)

    expect(
      (
        await ctx.request({
          method: 'GET',
          url: `/api/shared/games/${shareToken}/performances/${videoPerf.id}/video`,
          headers: { referer: `https://actor.example.com/game/${shareToken}` },
        })
      ).statusCode,
    ).toBe(200)

    expect(
      (
        await ctx.request({
          method: 'GET',
          url: `/api/shared/photos/${photoToken}`,
          headers: { referer: `https://actor.example.com/photo/${photoToken}` },
        })
      ).statusCode,
    ).toBe(200)

    expect((await ctx.request({
      method: 'GET',
      url: `/api/shared/photos/${photoToken}/video`,
      headers: { referer: `https://actor.example.com/api/shared/photos/${photoToken}/video` },
    })).statusCode).toBe(200)

    const allLogs = logLines.join('')
    expect(allLogs).toContain('/api/shared/games/[REDACTED]')
    expect(allLogs).toContain(`/api/shared/games/[REDACTED]/performances/${videoPerf.id}/video`)
    expect(allLogs).toContain('/api/shared/photos/[REDACTED]')
    expect(allLogs).toContain('/api/shared/photos/[REDACTED]/video')
    expect(allLogs).not.toContain(shareToken)
    expect(allLogs).not.toContain(photoToken)
    expect(allLogs).not.toContain(token)
  })
})
