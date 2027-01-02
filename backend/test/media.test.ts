import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AppError } from '../src/errors.js'
import { parseByteRange } from '../src/media/range.js'
import {
  redactMediaSignatureFromUrl,
  signMediaUrl,
  verifyMediaSignature,
} from '../src/media/signing.js'
import { MediaStorage } from '../src/media/storage.js'
import {
  detectThumbnailSignature,
  detectVideoSignature,
  extensionForMime,
  MAX_PHOTO_BYTES,
  MAX_THUMBNAIL_BYTES,
  MAX_VIDEO_BYTES,
  normalizeMime,
  validatePhotoMedia,
  validateThumbnailMedia,
  validateVideoMedia,
} from '../src/media/validation.js'
import {
  generateShareToken,
  isValidShareToken,
  redactShareTokenFromUrl,
} from '../src/share.js'

function makeWebmHead(): Buffer {
  return Buffer.concat([
    Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x82, 0x84]),
    Buffer.from('webm', 'ascii'),
    Buffer.alloc(32, 0),
  ])
}

function makeMp4Head(boxSize = 24): Buffer {
  const buf = Buffer.alloc(24, 0)
  buf.writeUInt32BE(boxSize, 0)
  buf.write('ftyp', 4, 'ascii')
  buf.write('isom', 8, 'ascii')
  return buf
}

function makeJpegHead(): Buffer {
  return Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46])
}

function makeWebpHead(): Buffer {
  const buf = Buffer.alloc(16, 0)
  buf.write('RIFF', 0, 'ascii')
  buf.writeUInt32LE(8, 4)
  buf.write('WEBP', 8, 'ascii')
  buf.write('VP8 ', 12, 'ascii')
  return buf
}

function makePngHead(): Buffer {
  return Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d])
}

describe('media validation', () => {
  it('normalizes MIME types and validates matching video signatures', () => {
    expect(normalizeMime('Video/WebM; codecs=vp8,opus')).toBe('video/webm')
    expect(normalizeMime('  image/jpeg ; charset=binary ')).toBe('image/jpeg')
    expect(normalizeMime(undefined)).toBeNull()
    expect(normalizeMime('   ')).toBeNull()

    expect(detectVideoSignature(makeWebmHead())).toBe('video/webm')
    expect(detectVideoSignature(makeMp4Head(24))).toBe('video/mp4')
    expect(detectVideoSignature(makeMp4Head(0))).toBe('video/mp4')
    expect(detectVideoSignature(makeMp4Head(1))).toBe('video/mp4')
    expect(detectVideoSignature(makeMp4Head(4))).toBeNull()

    expect(validateVideoMedia('video/webm;codecs=vp8,opus', makeWebmHead())).toBe('video/webm')
    expect(validateVideoMedia('video/mp4', makeMp4Head())).toBe('video/mp4')

    expect(extensionForMime('video/webm')).toBe('webm')
    expect(extensionForMime('video/mp4')).toBe('mp4')
    expect(extensionForMime('image/jpeg')).toBe('jpg')
    expect(extensionForMime('image/webp')).toBe('webp')
  })

  it('validates matching thumbnail signatures', () => {
    expect(detectThumbnailSignature(makeJpegHead())).toBe('image/jpeg')
    expect(detectThumbnailSignature(makeWebpHead())).toBe('image/webp')
    expect(detectThumbnailSignature(makePngHead())).toBeNull()

    expect(validateThumbnailMedia('image/jpeg', makeJpegHead())).toBe('image/jpeg')
    expect(validateThumbnailMedia('image/webp', makeWebpHead())).toBe('image/webp')
  })

  it('accepts only JPEG with matching signature for shared photos', () => {
    expect(MAX_PHOTO_BYTES).toBe(5 * 1024 * 1024)
    expect(validatePhotoMedia('image/jpeg', makeJpegHead())).toBe('image/jpeg')
    expect(validatePhotoMedia('Image/JPEG; charset=binary', makeJpegHead())).toBe('image/jpeg')

    const rejected: Array<() => unknown> = [
      () => validatePhotoMedia('image/webp', makeWebpHead()),
      () => validatePhotoMedia('image/png', makePngHead()),
      () => validatePhotoMedia('image/jpeg', makePngHead()),
      () => validatePhotoMedia('image/jpeg', makeWebpHead()),
      () => validatePhotoMedia(undefined, makeJpegHead()),
    ]
    for (const run of rejected) {
      expect(run).toThrow(AppError)
    }
  })

  it('rejects spoofed MIME mismatches and unsupported types with 415', () => {
    const cases: Array<() => unknown> = [
      () => validateVideoMedia('video/webm', makeMp4Head()),
      () => validateVideoMedia('video/mp4', makeWebmHead()),
      () => validateVideoMedia('video/quicktime', makeMp4Head()),
      () => validateVideoMedia('video/webm', makePngHead()),
      () => validateVideoMedia(undefined, makeWebmHead()),
      () => validateThumbnailMedia('image/jpeg', makeWebpHead()),
      () => validateThumbnailMedia('image/webp', makeJpegHead()),
      () => validateThumbnailMedia('image/png', makePngHead()),
      () => validateThumbnailMedia('image/jpeg', makePngHead()),
    ]

    for (const run of cases) {
      try {
        run()
        expect.unreachable('Expected validation to throw AppError(415)')
      } catch (err) {
        expect(err).toBeInstanceOf(AppError)
        expect((err as AppError).statusCode).toBe(415)
        expect((err as AppError).code).toBe('UNSUPPORTED_MEDIA_TYPE')
      }
    }
  })
})

describe('MediaStorage', () => {
  let tempRoot: string
  let storage: MediaStorage

  beforeEach(async () => {
    tempRoot = await mkdtemp(path.join(os.tmpdir(), 'actor-party-media-'))
    storage = new MediaStorage(tempRoot)
  })

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true })
  })

  it('stages a stream, captures head bytes, commits atomically, and removes game dirs', async () => {
    const payload = Buffer.concat([makeWebmHead(), Buffer.alloc(128, 0xab)])
    const staged = await storage.stageStream(Readable.from([payload.subarray(0, 10), payload.subarray(10)]), MAX_VIDEO_BYTES)

    expect(staged.size).toBe(payload.length)
    expect(staged.head.length).toBe(64)
    expect(staged.head.equals(payload.subarray(0, 64))).toBe(true)
    expect(staged.sha256).toBe(createHash('sha256').update(payload).digest('hex'))

    const gameId = randomUUID()
    const performanceId = randomUUID()
    const relPath = storage.gameRelativePath(gameId, performanceId, 'video', 'webm')
    expect(relPath).toBe(`games/${gameId}/${performanceId}.webm`)
    const photoId = randomUUID()
    expect(storage.photoRelativePath(gameId, photoId, 'jpg')).toBe(
      `games/${gameId}/photos/${photoId}.jpg`,
    )

    await storage.commitFile(staged.tempPath, relPath)
    const written = await readFile(storage.resolvePath(relPath))
    expect(written.equals(payload)).toBe(true)

    const tmpRemaining = await readdir(path.join(tempRoot, '.tmp'))
    expect(tmpRemaining).toEqual([])

    await storage.removeGameDir(gameId)
    await expect(stat(storage.resolvePath(relPath))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rejects empty streams and cleans up temp files', async () => {
    await expect(storage.stageStream(Readable.from([]), MAX_THUMBNAIL_BYTES)).rejects.toMatchObject({
      statusCode: 400,
      code: 'VALIDATION_ERROR',
    })

    const tmpRemaining = await readdir(path.join(tempRoot, '.tmp'))
    expect(tmpRemaining).toEqual([])
  })

  it('stops staging and deletes temp file when stream exceeds byte limits', async () => {
    const chunk = Buffer.alloc(256 * 1024, 0x42)
    let chunksYielded = 0
    const oversizeStream = new Readable({
      read() {
        chunksYielded += 1
        this.push(chunk)
      },
    })

    await expect(storage.stageStream(oversizeStream, MAX_THUMBNAIL_BYTES)).rejects.toMatchObject({
      statusCode: 413,
      code: 'PAYLOAD_TOO_LARGE',
    })
    expect(chunksYielded).toBeLessThanOrEqual(6)

    const tmpRemaining = await readdir(path.join(tempRoot, '.tmp'))
    expect(tmpRemaining).toEqual([])

    const oversizeVideo = Readable.from([Buffer.alloc(MAX_VIDEO_BYTES + 1, 0x11)])
    await expect(storage.stageStream(oversizeVideo, MAX_VIDEO_BYTES)).rejects.toMatchObject({
      statusCode: 413,
      code: 'PAYLOAD_TOO_LARGE',
    })
    expect(await readdir(path.join(tempRoot, '.tmp'))).toEqual([])
  })

  it('blocks path traversal attempts', () => {
    expect(() => storage.resolvePath('../outside.webm')).toThrow(AppError)
    expect(() => storage.resolvePath('/etc/passwd')).toThrow(AppError)
    expect(() => storage.resolvePath('games/a/\0bad.webm')).toThrow(AppError)
    expect(() => storage.gameRelativePath('../bad', randomUUID(), 'video', 'webm')).toThrow(AppError)
  })

  it('rejects premature stream abort without error and cleans up the temp file', async () => {
    let pushed = false
    const abortedStream = new Readable({
      read() {
        if (!pushed) {
          pushed = true
          this.push(makeWebmHead())
          queueMicrotask(() => {
            this.destroy()
          })
        }
      },
    })

    await expect(storage.stageStream(abortedStream, MAX_VIDEO_BYTES)).rejects.toMatchObject({
      code: 'ERR_STREAM_PREMATURE_CLOSE',
    })
    expect(await readdir(path.join(tempRoot, '.tmp'))).toEqual([])
  })

  it('rejects stream error mid-upload and cleans up the temp file', async () => {
    let pushed = false
    const erroredStream = new Readable({
      read() {
        if (!pushed) {
          pushed = true
          this.push(makeWebmHead())
          queueMicrotask(() => {
            this.destroy(new Error('client socket reset'))
          })
        }
      },
    })

    await expect(storage.stageStream(erroredStream, MAX_VIDEO_BYTES)).rejects.toThrow(
      'client socket reset',
    )
    expect(await readdir(path.join(tempRoot, '.tmp'))).toEqual([])
  })

  it('cleans stale temp files without touching committed game files and handles missing .tmp', async () => {
    expect(await storage.cleanupStaleTemps()).toBe(0)

    const gameId = randomUUID()
    const perfId = randomUUID()
    const relPath = storage.gameRelativePath(gameId, perfId, 'video', 'webm')
    const committedPayload = makeWebmHead()
    const staged = await storage.stageStream(Readable.from([committedPayload]), MAX_VIDEO_BYTES)
    await storage.commitFile(staged.tempPath, relPath)

    const tmpDir = path.join(tempRoot, '.tmp')
    await mkdir(path.join(tmpDir, 'nested-stale'), { recursive: true })
    await writeFile(path.join(tmpDir, 'stale-1.part'), Buffer.from('partial-1'))
    await writeFile(path.join(tmpDir, 'stale-2.part'), Buffer.from('partial-2'))
    await writeFile(path.join(tmpDir, 'nested-stale', 'chunk.part'), Buffer.from('nested'))

    expect(await storage.cleanupStaleTemps()).toBe(3)
    expect(await readdir(tmpDir)).toEqual([])
    expect(await storage.cleanupStaleTemps()).toBe(0)

    const committedAfter = await readFile(storage.resolvePath(relPath))
    expect(committedAfter.equals(committedPayload)).toBe(true)
  })

  it('removes orphaned UUID game directories while preserving existing games and non-UUID entries', async () => {
    let queryCalls = 0
    expect(
      await storage.cleanupOrphanGameDirs(async () => {
        queryCalls += 1
        return new Set()
      }),
    ).toBe(0)
    expect(queryCalls).toBe(0)

    const existingGameId = randomUUID()
    const orphanGameId = randomUUID()
    const orphanUpperGameId = randomUUID().toUpperCase()
    const gamesDir = path.join(tempRoot, 'games')

    await mkdir(path.join(gamesDir, existingGameId), { recursive: true })
    await writeFile(path.join(gamesDir, existingGameId, 'clip.webm'), makeWebmHead())

    await mkdir(path.join(gamesDir, orphanGameId), { recursive: true })
    await writeFile(path.join(gamesDir, orphanGameId, 'clip.webm'), makeWebmHead())

    await mkdir(path.join(gamesDir, orphanUpperGameId), { recursive: true })
    await writeFile(path.join(gamesDir, orphanUpperGameId, 'clip.webm'), makeWebmHead())

    await mkdir(path.join(gamesDir, 'not-a-uuid-dir'), { recursive: true })
    await writeFile(path.join(gamesDir, 'not-a-uuid-dir', 'keep.txt'), Buffer.from('keep'))
    await writeFile(path.join(gamesDir, 'notes.txt'), Buffer.from('keep-file'))

    const queriedCandidates: string[][] = []
    const removed = await storage.cleanupOrphanGameDirs(async (candidateIds) => {
      queriedCandidates.push([...candidateIds])
      return new Set([existingGameId])
    })

    expect(removed).toBe(2)
    expect(queriedCandidates).toHaveLength(1)
    expect([...queriedCandidates[0]!].sort()).toEqual(
      [existingGameId, orphanGameId, orphanUpperGameId.toLowerCase()].sort(),
    )

    await expect(stat(path.join(gamesDir, orphanGameId))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(stat(path.join(gamesDir, orphanUpperGameId))).rejects.toMatchObject({
      code: 'ENOENT',
    })

    const preservedVideo = await readFile(path.join(gamesDir, existingGameId, 'clip.webm'))
    expect(preservedVideo.equals(makeWebmHead())).toBe(true)
    expect((await readFile(path.join(gamesDir, 'not-a-uuid-dir', 'keep.txt'))).toString()).toBe(
      'keep',
    )
    expect((await readFile(path.join(gamesDir, 'notes.txt'))).toString()).toBe('keep-file')

    expect(
      await storage.cleanupOrphanGameDirs(async () => new Set([existingGameId])),
    ).toBe(0)
  })
})

describe('media signing and URL redaction', () => {
  const secret = 'test-signing-secret-with-at-least-32-chars'
  const performanceId = '11111111-1111-4111-8111-111111111111'
  const nowMs = 1_700_000_000_000

  function parseSigned(url: string): { exp: string | undefined; sig: string | undefined } {
    const parsed = new URL(url, 'http://localhost')
    return {
      exp: parsed.searchParams.get('exp') ?? undefined,
      sig: parsed.searchParams.get('sig') ?? undefined,
    }
  }

  it('signs and verifies valid video and thumbnail URLs', () => {
    for (const kind of ['video', 'thumbnail'] as const) {
      const signed = signMediaUrl({ kind, performanceId, secret, nowMs, ttlSeconds: 600 })
      expect(signed.url).toContain(`/api/media/performances/${performanceId}/${kind}?exp=`)
      expect(signed.expiresAt).toBe(new Date(nowMs + 600_000).toISOString())

      const { exp, sig } = parseSigned(signed.url)
      expect(
        verifyMediaSignature({ kind, performanceId, exp, sig, secret, nowMs: nowMs + 600_000 }),
      ).toEqual({ ok: true })
    }
  })

  it('rejects tampered signatures, IDs, kinds, secrets, and expired links in the right order', () => {
    const signed = signMediaUrl({ kind: 'video', performanceId, secret, nowMs, ttlSeconds: 60 })
    const { exp, sig } = parseSigned(signed.url)

    const tamperedSig = `${sig?.slice(0, -1)}${sig?.endsWith('a') ? 'b' : 'a'}`
    expect(
      verifyMediaSignature({ kind: 'video', performanceId, exp, sig: tamperedSig, secret, nowMs }),
    ).toEqual({ ok: false, reason: 'invalid' })

    expect(
      verifyMediaSignature({
        kind: 'video',
        performanceId: '22222222-2222-4222-8222-222222222222',
        exp,
        sig,
        secret,
        nowMs,
      }),
    ).toEqual({ ok: false, reason: 'invalid' })

    expect(
      verifyMediaSignature({ kind: 'thumbnail', performanceId, exp, sig, secret, nowMs }),
    ).toEqual({ ok: false, reason: 'invalid' })

    expect(
      verifyMediaSignature({
        kind: 'video',
        performanceId,
        exp: String(Number(exp) - 10_000),
        sig,
        secret,
        nowMs,
      }),
    ).toEqual({ ok: false, reason: 'invalid' })

    expect(
      verifyMediaSignature({
        kind: 'video',
        performanceId,
        exp,
        sig,
        secret: 'wrong-secret-00000000000000000000000000',
        nowMs,
      }),
    ).toEqual({ ok: false, reason: 'invalid' })

    expect(
      verifyMediaSignature({
        kind: 'video',
        performanceId,
        exp,
        sig,
        secret,
        nowMs: nowMs + 61_000,
      }),
    ).toEqual({ ok: false, reason: 'expired' })
  })

  it('redacts media signatures from URLs without touching unrelated parameters', () => {
    expect(
      redactMediaSignatureFromUrl('/api/media/performances/id/video?exp=1700000600&sig=abc_123-XYZ'),
    ).toBe('/api/media/performances/id/video?exp=1700000600&sig=[REDACTED]')
    expect(
      redactMediaSignatureFromUrl('/api/media/performances/id/video?sig=secret&design=1'),
    ).toBe('/api/media/performances/id/video?sig=[REDACTED]&design=1')
  })

  it('generates valid share tokens and redacts them from shared URLs', () => {
    const token = generateShareToken()
    expect(isValidShareToken(token)).toBe(true)
    expect(isValidShareToken('short')).toBe(false)
    expect(isValidShareToken(`${'a'.repeat(42)}!`)).toBe(false)

    expect(redactShareTokenFromUrl(`/api/shared/games/${token}`)).toBe(
      '/api/shared/games/[REDACTED]',
    )
    expect(
      redactShareTokenFromUrl(
        `/api/shared/games/${token}/performances/${performanceId}/video?x=1`,
      ),
    ).toBe(`/api/shared/games/[REDACTED]/performances/${performanceId}/video?x=1`)
    expect(redactShareTokenFromUrl(`/api/shared/photos/${token}`)).toBe(
      '/api/shared/photos/[REDACTED]',
    )
    expect(redactShareTokenFromUrl(`/game/${token}`)).toBe('/game/[REDACTED]')
    expect(redactShareTokenFromUrl(`/photo/${token}`)).toBe('/photo/[REDACTED]')
    expect(redactShareTokenFromUrl(`/api/games/${performanceId}/share`)).toBe(
      `/api/games/${performanceId}/share`,
    )
    expect(redactShareTokenFromUrl(`/api/games/${performanceId}/photos`)).toBe(
      `/api/games/${performanceId}/photos`,
    )
  })
})

describe('parseByteRange', () => {
  it('handles full, partial, open-ended, suffix, and clamped ranges', () => {
    expect(parseByteRange(undefined, 100)).toEqual({ kind: 'full' })
    expect(parseByteRange('bytes=0-9', 100)).toEqual({ kind: 'partial', start: 0, end: 9 })
    expect(parseByteRange('bytes=10-', 100)).toEqual({ kind: 'partial', start: 10, end: 99 })
    expect(parseByteRange('bytes=-5', 100)).toEqual({ kind: 'partial', start: 95, end: 99 })
    expect(parseByteRange('bytes=-500', 100)).toEqual({ kind: 'partial', start: 0, end: 99 })
    expect(parseByteRange('bytes=90-500', 100)).toEqual({ kind: 'partial', start: 90, end: 99 })
  })

  it('returns unsatisfiable for invalid, empty-file, multi-range, and out-of-bounds headers', () => {
    expect(parseByteRange('bytes=0-0', 0)).toEqual({ kind: 'unsatisfiable' })
    expect(parseByteRange('bytes=100-110', 100)).toEqual({ kind: 'unsatisfiable' })
    expect(parseByteRange('bytes=100-', 100)).toEqual({ kind: 'unsatisfiable' })
    expect(parseByteRange('bytes=20-10', 100)).toEqual({ kind: 'unsatisfiable' })
    expect(parseByteRange('bytes=-0', 100)).toEqual({ kind: 'unsatisfiable' })
    expect(parseByteRange('bytes=-', 100)).toEqual({ kind: 'unsatisfiable' })
    expect(parseByteRange('items=0-5', 100)).toEqual({ kind: 'unsatisfiable' })
    expect(parseByteRange('bytes=0-1, 2-3', 100)).toEqual({ kind: 'unsatisfiable' })
    expect(parseByteRange('bytes=abc-def', 100)).toEqual({ kind: 'unsatisfiable' })
    expect(parseByteRange('', 100)).toEqual({ kind: 'unsatisfiable' })
  })
})
