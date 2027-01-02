import { createHash, randomUUID } from 'node:crypto'
import type { Dirent } from 'node:fs'
import { mkdir, open, readdir, rename, rm, unlink, type FileHandle } from 'node:fs/promises'
import path from 'node:path'
import type { Readable } from 'node:stream'
import { AppError } from '../errors.js'

const HEAD_CAPTURE_BYTES = 64
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const EXT_REGEX = /^[a-z0-9]{1,8}$/

export interface StagedMediaFile {
  readonly tempPath: string
  readonly size: number
  readonly head: Buffer
  readonly sha256: string
}

function isEnoent(err: unknown): boolean {
  return typeof err === 'object' && err !== null && 'code' in err && err.code === 'ENOENT'
}

async function writeFullBuffer(handle: FileHandle, chunk: Buffer): Promise<void> {
  let offset = 0
  while (offset < chunk.length) {
    const { bytesWritten } = await handle.write(chunk, offset, chunk.length - offset)
    if (bytesWritten <= 0) {
      throw new Error('Failed to write bytes to temporary media file')
    }
    offset += bytesWritten
  }
}

export class MediaStorage {
  private readonly rootDir: string

  constructor(mediaDir: string) {
    this.rootDir = path.resolve(mediaDir)
  }

  resolvePath(relativePath: string): string {
    if (!relativePath || relativePath.includes('\0') || path.isAbsolute(relativePath)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid media path')
    }
    const fullPath = path.resolve(this.rootDir, relativePath)
    const rel = path.relative(this.rootDir, fullPath)
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid media path')
    }
    return fullPath
  }

  gameRelativePath(
    gameId: string,
    performanceId: string,
    kind: 'video' | 'thumbnail',
    ext: string,
  ): string {
    if (!UUID_REGEX.test(gameId) || !UUID_REGEX.test(performanceId) || !EXT_REGEX.test(ext)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid media path parameters')
    }
    const suffix = kind === 'thumbnail' ? `.thumb.${ext}` : `.${ext}`
    return `games/${gameId}/${performanceId}${suffix}`
  }

  photoRelativePath(gameId: string, photoId: string, ext: string): string {
    if (!UUID_REGEX.test(gameId) || !UUID_REGEX.test(photoId) || !EXT_REGEX.test(ext)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid media path parameters')
    }
    return `games/${gameId}/photos/${photoId}.${ext}`
  }

  async stageStream(stream: Readable, maxBytes: number): Promise<StagedMediaFile> {
    const tmpDir = path.join(this.rootDir, '.tmp')
    await mkdir(tmpDir, { recursive: true })
    const tempPath = path.join(tmpDir, `${randomUUID()}.part`)

    let handle: FileHandle | null = null
    let size = 0
    const headParts: Buffer[] = []
    let headLen = 0
    const hash = createHash('sha256')

    try {
      handle = await open(tempPath, 'wx')

      for await (const rawChunk of stream) {
        const chunk = Buffer.isBuffer(rawChunk)
          ? rawChunk
          : typeof rawChunk === 'string'
            ? Buffer.from(rawChunk)
            : Buffer.from(rawChunk as Uint8Array)

        if (chunk.length === 0) {
          continue
        }

        if (size + chunk.length > maxBytes) {
          stream.destroy()
          throw new AppError(
            413,
            'PAYLOAD_TOO_LARGE',
            `Uploaded file exceeds maximum allowed size of ${maxBytes} bytes`,
          )
        }

        if (headLen < HEAD_CAPTURE_BYTES) {
          const take = Math.min(HEAD_CAPTURE_BYTES - headLen, chunk.length)
          headParts.push(Buffer.from(chunk.subarray(0, take)))
          headLen += take
        }

        await writeFullBuffer(handle, chunk)
        hash.update(chunk)
        size += chunk.length
      }

      if (stream.errored) {
        throw stream.errored
      }
      if (!stream.readableEnded) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Upload stream ended prematurely')
      }

      await handle.close()
      handle = null

      if (size === 0) {
        await this.cleanupTemp(tempPath)
        throw new AppError(400, 'VALIDATION_ERROR', 'Uploaded file is empty')
      }

      return {
        tempPath,
        size,
        head: Buffer.concat(headParts, headLen),
        sha256: hash.digest('hex'),
      }
    } catch (err) {
      if (handle) {
        await handle.close().catch(() => undefined)
      }
      if (!stream.destroyed) {
        stream.destroy()
      }
      await this.cleanupTemp(tempPath)
      throw err
    }
  }

  async commitFile(tempPath: string, relativePath: string): Promise<void> {
    const targetPath = this.resolvePath(relativePath)
    await mkdir(path.dirname(targetPath), { recursive: true })
    await rename(tempPath, targetPath)
  }

  async cleanupTemp(tempPath: string | null | undefined): Promise<void> {
    if (!tempPath) {
      return
    }
    try {
      await unlink(tempPath)
    } catch (err) {
      if (!isEnoent(err)) {
        throw err
      }
    }
  }

  async cleanupStaleTemps(): Promise<number> {
    const tmpDir = path.join(this.rootDir, '.tmp')
    let entries: string[]
    try {
      entries = await readdir(tmpDir)
    } catch (err) {
      if (isEnoent(err)) {
        return 0
      }
      throw err
    }

    for (const entry of entries) {
      await rm(path.join(tmpDir, entry), { recursive: true, force: true })
    }
    return entries.length
  }

  async removeGameDir(gameId: string): Promise<void> {
    if (!UUID_REGEX.test(gameId)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid game identifier')
    }
    const targetDir = this.resolvePath(path.join('games', gameId))
    await rm(targetDir, { recursive: true, force: true })
  }

  async cleanupOrphanGameDirs(
    findExistingGameIds: (candidateIds: readonly string[]) => Promise<ReadonlySet<string>>,
  ): Promise<number> {
    const gamesDir = path.join(this.rootDir, 'games')
    let entries: Dirent[]
    try {
      entries = await readdir(gamesDir, { withFileTypes: true })
    } catch (err) {
      if (isEnoent(err)) {
        return 0
      }
      throw err
    }

    const candidates = entries.filter(
      (entry) => entry.isDirectory() && UUID_REGEX.test(entry.name),
    )
    if (candidates.length === 0) {
      return 0
    }

    const uniqueCandidateIds = Array.from(
      new Set(candidates.map((entry) => entry.name.toLowerCase())),
    )
    const existingIds = await findExistingGameIds(uniqueCandidateIds)
    const existingLower = new Set(Array.from(existingIds, (id) => id.toLowerCase()))

    let removed = 0
    for (const entry of candidates) {
      if (!existingLower.has(entry.name.toLowerCase())) {
        await rm(path.join(gamesDir, entry.name), { recursive: true, force: true })
        removed += 1
      }
    }
    return removed
  }
}
