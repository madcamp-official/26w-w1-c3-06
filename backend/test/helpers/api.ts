import { randomUUID } from 'node:crypto'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import type { FastifyServerOptions } from 'fastify'
import type { Pool } from 'pg'
import { buildApp, type BuiltApp } from '../../src/app.js'
import type { AppConfig } from '../../src/config.js'
import {
  createDeviceResponseSchema,
  type CreateGameRequest,
  type ScorerKind,
} from '../../src/contracts.js'
import type { RateLimitConfig, RateLimiter } from '../../src/rate-limit.js'
import {
  DEFAULT_GEMINI_MODEL,
  DEFAULT_GEMINI_SAMPLES,
  type GeminiSamples,
} from '../../src/scoring/gemini-scorer.js'
import { MockScorer } from '../../src/scoring/mock-scorer.js'
import type { Scorer } from '../../src/scoring/scorer.js'

export const TEST_MEDIA_SECRET = '0123456789abcdef0123456789abcdef0123456789abcdef'

export function makeWebmPayload(extraSize = 64): Buffer {
  const head = Buffer.concat([
    Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x82, 0x84]),
    Buffer.from('webm', 'ascii'),
  ])
  const body = Buffer.alloc(Math.max(0, extraSize))
  for (let i = 0; i < body.length; i++) {
    body[i] = (i * 31 + 7) & 0xff
  }
  return Buffer.concat([head, body])
}

export function makeMp4Payload(extraSize = 64): Buffer {
  const head = Buffer.alloc(24, 0)
  head.writeUInt32BE(24, 0)
  head.write('ftyp', 4, 'ascii')
  head.write('isom', 8, 'ascii')
  const body = Buffer.alloc(Math.max(0, extraSize), 0x42)
  return Buffer.concat([head, body])
}

export function makeJpegPayload(extraSize = 64): Buffer {
  const head = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46])
  const body = Buffer.alloc(Math.max(0, extraSize), 0x22)
  return Buffer.concat([head, body])
}

export function makeWebpPayload(extraSize = 64): Buffer {
  const head = Buffer.alloc(16, 0)
  head.write('RIFF', 0, 'ascii')
  head.writeUInt32LE(8 + extraSize, 4)
  head.write('WEBP', 8, 'ascii')
  head.write('VP8 ', 12, 'ascii')
  const body = Buffer.alloc(Math.max(0, extraSize), 0x33)
  return Buffer.concat([head, body])
}

export function makePngPayload(): Buffer {
  return Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  ])
}

export interface MultipartFilePart {
  readonly name: string
  readonly filename: string
  readonly contentType: string
  readonly content: Buffer
}

export function buildMultipartPayload(parts: readonly MultipartFilePart[]): {
  readonly body: Buffer
  readonly contentType: string
} {
  const boundary = `----ActorPartyBoundary${randomUUID().replace(/-/g, '')}`
  const chunks: Buffer[] = []

  for (const part of parts) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\n` +
          `Content-Disposition: form-data; name="${part.name}"; filename="${part.filename}"\r\n` +
          `Content-Type: ${part.contentType}\r\n\r\n`,
        'utf8',
      ),
    )
    chunks.push(part.content)
    chunks.push(Buffer.from('\r\n', 'utf8'))
  }

  chunks.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'))
  return {
    body: Buffer.concat(chunks),
    contentType: `multipart/form-data; boundary=${boundary}`,
  }
}

export interface TestHttpRequest {
  readonly method: 'GET' | 'HEAD' | 'POST' | 'PUT' | 'DELETE'
  readonly url: string
  readonly headers?: Record<string, string>
  readonly payload?: unknown
}

export interface TestHttpResponse {
  readonly statusCode: number
  readonly headers: http.IncomingHttpHeaders
  readonly rawPayload: Buffer
  readonly body: string
  json(): unknown
}

function sendHttpRequest(baseUrl: string, options: TestHttpRequest): Promise<TestHttpResponse> {
  return new Promise((resolve, reject) => {
    const target = new URL(options.url, baseUrl)
    const headers: Record<string, string> = { ...options.headers }
    let bodyBuf: Buffer | undefined

    if (options.payload !== undefined) {
      if (Buffer.isBuffer(options.payload)) {
        bodyBuf = options.payload
      } else if (typeof options.payload === 'string') {
        bodyBuf = Buffer.from(options.payload, 'utf8')
      } else {
        bodyBuf = Buffer.from(JSON.stringify(options.payload), 'utf8')
        if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) {
          headers['content-type'] = 'application/json'
        }
      }
      headers['content-length'] = String(bodyBuf.length)
    }

    let settled = false
    let receivedResponse = false

    const req = http.request(
      target,
      {
        method: options.method,
        headers,
      },
      (res) => {
        receivedResponse = true
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => {
          chunks.push(chunk)
        })
        res.on('end', () => {
          if (settled) {
            return
          }
          settled = true
          const rawPayload = Buffer.concat(chunks)
          const body = rawPayload.toString('utf8')
          resolve({
            statusCode: res.statusCode ?? 0,
            headers: res.headers,
            rawPayload,
            body,
            json() {
              return JSON.parse(body) as unknown
            },
          })
        })
        res.on('error', (err) => {
          if (!settled) {
            settled = true
            reject(err)
          }
        })
      },
    )

    req.on('error', (err) => {
      if (settled || receivedResponse) {
        return
      }
      const code = (err as NodeJS.ErrnoException).code
      if (code === 'EPIPE' || code === 'ECONNRESET') {
        return
      }
      settled = true
      reject(err)
    })

    if (bodyBuf) {
      req.end(bodyBuf)
    } else {
      req.end()
    }
  })
}

export interface CreateTestAppOptions {
  readonly pool: Pool
  readonly databaseUrl: string
  readonly mediaDir?: string
  readonly scorer?: Scorer
  readonly scorerKind?: ScorerKind
  readonly geminiApiKey?: string
  readonly geminiModel?: string
  readonly geminiSamples?: GeminiSamples
  readonly dailyScoringLimit?: number
  readonly publicLeaderboardIncludeMock?: boolean
  readonly trustProxy?: boolean | number
  readonly trustCfConnectingIp?: boolean
  readonly rateLimiter?: RateLimiter
  readonly rateLimits?: Partial<RateLimitConfig>
  readonly scoringQueueOptions?: {
    readonly maxConcurrency?: number
    readonly timeoutMs?: number
    readonly maxRetries?: number
    readonly retryDelayMs?: number
  }
  readonly logger?: FastifyServerOptions['logger']
  readonly now?: () => number
}

export interface TestAppContext extends BuiltApp {
  readonly config: AppConfig
  readonly mediaDir: string
  readonly baseUrl: string
  request(options: TestHttpRequest): Promise<TestHttpResponse>
  close(): Promise<void>
}

export async function createTestApp(options: CreateTestAppOptions): Promise<TestAppContext> {
  const ownsMediaDir = options.mediaDir === undefined
  const mediaDir =
    options.mediaDir ?? (await mkdtemp(path.join(os.tmpdir(), 'actor-party-api-media-')))

  const config: AppConfig = {
    databaseUrl: options.databaseUrl,
    port: 0,
    host: '127.0.0.1',
    mediaDir,
    mediaUrlSecret: TEST_MEDIA_SECRET,
    scorer: options.scorerKind ?? options.scorer?.kind ?? 'mock',
    geminiApiKey: options.geminiApiKey,
    geminiModel: options.geminiModel ?? DEFAULT_GEMINI_MODEL,
    geminiSamples: options.geminiSamples ?? DEFAULT_GEMINI_SAMPLES,
    publicLeaderboardIncludeMock: options.publicLeaderboardIncludeMock ?? false,
    dailyScoringLimit: options.dailyScoringLimit ?? 500,
    trustProxy: options.trustProxy ?? false,
    trustCfConnectingIp: options.trustCfConnectingIp ?? false,
  }

  const built = buildApp({
    config,
    pool: options.pool,
    scorer: options.scorer ?? new MockScorer({ minDelayMs: 0, maxDelayMs: 0 }),
    rateLimiter: options.rateLimiter,
    rateLimits: options.rateLimits,
    scoringQueueOptions: options.scoringQueueOptions,
    logger: options.logger ?? { level: 'silent' },
    now: options.now,
  })

  const baseUrl = await built.app.listen({ host: '127.0.0.1', port: 0 })

  return {
    ...built,
    config,
    mediaDir,
    baseUrl,
    request(reqOptions: TestHttpRequest) {
      return sendHttpRequest(baseUrl, reqOptions)
    },
    async close() {
      await built.app.close()
      await built.scoringQueue.shutdown()
      if (ownsMediaDir) {
        await rm(mediaDir, { recursive: true, force: true })
      }
    },
  }
}

export async function registerDevice(ctx: TestAppContext): Promise<string> {
  const res = await ctx.request({
    method: 'POST',
    url: '/api/devices',
  })
  if (res.statusCode !== 201) {
    throw new Error(`Expected 201 from POST /api/devices, received ${res.statusCode}: ${res.body}`)
  }
  const parsed = createDeviceResponseSchema.parse(res.json())
  return parsed.token
}

export function authHeaders(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` }
}

export function makeCreateGameBody(
  playerCount: 2 | 3 | 4 = 3,
  overrides: Partial<CreateGameRequest> = {},
): CreateGameRequest {
  const names = ['지민', '태형', '정국', '남준'].slice(0, playerCount)
  return {
    id: randomUUID(),
    line: '우리 지금 당장 떠나야 해.',
    emotions: ['분노', '기쁨', '슬픔', '놀람'],
    players: names.map((name) => ({ id: randomUUID(), name })),
    consentVersion: 'v1',
    ...overrides,
  }
}

export async function listTempFiles(mediaDir: string): Promise<string[]> {
  try {
    return await readdir(path.join(mediaDir, '.tmp'))
  } catch (err) {
    if (typeof err === 'object' && err !== null && 'code' in err && err.code === 'ENOENT') {
      return []
    }
    throw err
  }
}
