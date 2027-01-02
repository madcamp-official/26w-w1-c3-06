import multipart from '@fastify/multipart'
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify'
import type { Pool } from 'pg'
import { ZodError } from 'zod'
import { ConfigError, type AppConfig } from './config.js'
import { codePointLength } from './contracts.js'
import { AppError, formatErrorBody } from './errors.js'
import { redactMediaSignatureFromUrl } from './media/signing.js'
import { MediaStorage } from './media/storage.js'
import { MAX_VIDEO_BYTES } from './media/validation.js'
import {
  DEFAULT_RATE_LIMITS,
  RateLimiter,
  RateLimitError,
  type RateLimitConfig,
} from './rate-limit.js'
import type { RouteContext } from './routes/context.js'
import { registerDeviceRoutes } from './routes/devices.js'
import { registerGameRoutes } from './routes/games.js'
import { registerHealthRoutes } from './routes/health.js'
import { registerLeaderboardRoutes } from './routes/leaderboard.js'
import { registerMediaRoutes } from './routes/media.js'
import { registerPerformanceRoutes } from './routes/performances.js'
import { registerShareRoutes } from './routes/share.js'
import { redactShareTokenFromUrl } from './share.js'
import {
  GEMINI_RETRY_DELAY_MS,
  GEMINI_SAMPLE_DEADLINE_MS,
  GEMINI_TIMEOUT_MS,
  GeminiScorer,
} from './scoring/gemini-scorer.js'
import { MockScorer } from './scoring/mock-scorer.js'
import { ScoringQueue } from './scoring/queue.js'
import type { Scorer } from './scoring/scorer.js'

const LOG_REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers["authorization"]',
  'req.headers.referer',
  'req.headers["referer"]',
  'req.headers["x-goog-api-key"]',
  '*.apiKey',
  '*.geminiApiKey',
  '*.token',
  '*.sig',
  '*.signature',
  'token',
  'sig',
]

const JSON_BODY_LIMIT_BYTES = 16 * 1024
const MAX_VALIDATION_ISSUES = 5
const MAX_VALIDATION_MESSAGE_CHARS = 500
const MULTIPART_FILE_SIZE_CAP = MAX_VIDEO_BYTES + 1024 * 1024

export interface BuildAppOptions {
  readonly config: AppConfig
  readonly pool: Pool
  readonly scorer?: Scorer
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

export interface BuiltApp {
  readonly app: FastifyInstance
  readonly scoringQueue: ScoringQueue
  readonly storage: MediaStorage
}

function buildLoggerOption(
  input: FastifyServerOptions['logger'],
): FastifyServerOptions['logger'] {
  if (input === false) {
    return false
  }
  const base = input === true || input === undefined ? {} : input
  return {
    ...base,
    redact: {
      paths: LOG_REDACT_PATHS,
      censor: '[REDACTED]',
    },
    serializers: {
      ...base.serializers,
      req(request) {
        return {
          method: request.method,
          url: redactShareTokenFromUrl(redactMediaSignatureFromUrl(request.url)),
          host: request.host,
          remoteAddress: request.ip,
          remotePort: request.socket?.remotePort,
        }
      },
    },
  }
}

function truncateCodePoints(value: string, maxChars: number): string {
  let codePoints = 0
  let cutIndex = 0
  let ellipsisCutIndex = 0
  const keepBeforeEllipsis = Math.max(0, maxChars - 3)

  for (const ch of value) {
    codePoints += 1
    cutIndex += ch.length
    if (codePoints === keepBeforeEllipsis) {
      ellipsisCutIndex = cutIndex
    }
    if (codePoints > maxChars) {
      if (maxChars <= 3) {
        return value.slice(0, cutIndex - ch.length)
      }
      return `${value.slice(0, ellipsisCutIndex)}...`
    }
  }
  return value
}

export function formatZodError(err: ZodError): string {
  if (err.issues.length === 0) {
    return 'Invalid request'
  }

  const shownIssues = err.issues.slice(0, MAX_VALIDATION_ISSUES)
  const details = shownIssues.map((issue) => {
    const message = issue.code === 'unrecognized_keys' ? 'Unrecognized key(s)' : issue.message
    return issue.path.length > 0 ? `${issue.path.map(String).join('.')}: ${message}` : message
  })
  const joined = details.join('; ')
  const remaining = err.issues.length - shownIssues.length

  if (remaining > 0) {
    const suffix = `; and ${remaining} more issue(s)`
    if (codePointLength(joined) + codePointLength(suffix) <= MAX_VALIDATION_MESSAGE_CHARS) {
      return `${joined}${suffix}`
    }
  }

  return truncateCodePoints(joined, MAX_VALIDATION_MESSAGE_CHARS)
}

function getFastifyErrorCode(err: unknown): string | undefined {
  if (typeof err === 'object' && err !== null && 'code' in err && typeof err.code === 'string') {
    return err.code
  }
  return undefined
}

function toFastifyTrustProxy(value: boolean | number): FastifyServerOptions['trustProxy'] {
  if (typeof value === 'boolean') {
    return value
  }
  if (value <= 0) {
    return false
  }
  return (_address: string, hop: number) => hop < value
}

function computeGeminiSampleDeadlineMs(effectiveTimeoutMs: number): number {
  if (effectiveTimeoutMs === GEMINI_TIMEOUT_MS) {
    return GEMINI_SAMPLE_DEADLINE_MS
  }
  return Math.max(
    1,
    effectiveTimeoutMs - Math.min(3_000, Math.max(1, Math.floor(effectiveTimeoutMs * 0.2))),
  )
}

function createScorer(config: AppConfig, sampleDeadlineMs: number): Scorer {
  if (config.scorer === 'gemini') {
    if (!config.geminiApiKey) {
      throw new ConfigError('GEMINI_API_KEY is required when SCORER is "gemini"')
    }
    return new GeminiScorer({
      apiKey: config.geminiApiKey,
      model: config.geminiModel,
      samples: config.geminiSamples,
      sampleDeadlineMs,
    })
  }
  return new MockScorer()
}

export function buildApp(options: BuildAppOptions): BuiltApp {
  const app = Fastify({
    bodyLimit: JSON_BODY_LIMIT_BYTES,
    trustProxy: toFastifyTrustProxy(options.config.trustProxy),
    logger: buildLoggerOption(options.logger),
  })

  const storage = new MediaStorage(options.config.mediaDir)
  const effectiveGeminiTimeoutMs = options.scoringQueueOptions?.timeoutMs ?? GEMINI_TIMEOUT_MS
  const scorer =
    options.scorer ??
    createScorer(options.config, computeGeminiSampleDeadlineMs(effectiveGeminiTimeoutMs))
  const rateLimiter = options.rateLimiter ?? new RateLimiter()
  const rateLimits: RateLimitConfig = {
    ...DEFAULT_RATE_LIMITS,
    ...options.rateLimits,
  }
  const defaultTimeoutMs = scorer.kind === 'gemini' ? GEMINI_TIMEOUT_MS : undefined
  const defaultRetryDelayMs = scorer.kind === 'gemini' ? GEMINI_RETRY_DELAY_MS : undefined
  const scoringQueue = new ScoringQueue({
    pool: options.pool,
    storage,
    scorer,
    maxConcurrency: options.scoringQueueOptions?.maxConcurrency,
    timeoutMs: options.scoringQueueOptions?.timeoutMs ?? defaultTimeoutMs,
    maxRetries: options.scoringQueueOptions?.maxRetries,
    retryDelayMs: options.scoringQueueOptions?.retryDelayMs ?? defaultRetryDelayMs,
    logger: app.log,
  })

  const ctx: RouteContext = {
    config: options.config,
    pool: options.pool,
    storage,
    scoringQueue,
    rateLimiter,
    rateLimits,
    now: options.now ?? (() => Date.now()),
  }

  app.register(multipart, {
    limits: {
      fileSize: MULTIPART_FILE_SIZE_CAP,
      files: 2,
      fields: 10,
    },
  })

  app.setNotFoundHandler((_request, reply) => {
    return reply.status(404).send(formatErrorBody('NOT_FOUND', 'Route not found'))
  })

  app.setErrorHandler((err, request, reply) => {
    if (err instanceof RateLimitError) {
      reply.header('Retry-After', String(err.retryAfterSec))
      return reply.status(err.statusCode).send(err.toBody())
    }

    if (err instanceof AppError) {
      return reply.status(err.statusCode).send(err.toBody())
    }

    if (err instanceof ZodError) {
      return reply.status(400).send(formatErrorBody('VALIDATION_ERROR', formatZodError(err)))
    }

    const code = getFastifyErrorCode(err)
    switch (code) {
      case 'FST_REQ_FILE_TOO_LARGE':
      case 'FST_ERR_CTP_BODY_TOO_LARGE':
        return reply
          .status(413)
          .send(formatErrorBody('PAYLOAD_TOO_LARGE', 'Uploaded payload exceeds maximum size'))
      case 'FST_INVALID_MULTIPART_CONTENT_TYPE':
      case 'FST_ERR_CTP_INVALID_MEDIA_TYPE':
        return reply
          .status(415)
          .send(formatErrorBody('UNSUPPORTED_MEDIA_TYPE', 'Unsupported content type'))
      case 'FST_PARTS_LIMIT':
      case 'FST_FILES_LIMIT':
      case 'FST_FIELDS_LIMIT':
      case 'FST_PROTO_VIOLATION':
      case 'FST_ERR_CTP_INVALID_JSON_BODY':
      case 'FST_ERR_CTP_EMPTY_JSON_BODY':
        return reply.status(400).send(formatErrorBody('VALIDATION_ERROR', 'Malformed request body'))
      default:
        break
    }

    request.log.error({ err }, 'Unhandled request error')
    return reply.status(500).send(formatErrorBody('INTERNAL_ERROR', 'Internal server error'))
  })

  registerHealthRoutes(app, ctx)
  registerDeviceRoutes(app, ctx)
  registerGameRoutes(app, ctx)
  registerPerformanceRoutes(app, ctx)
  registerMediaRoutes(app, ctx)
  registerLeaderboardRoutes(app, ctx)
  registerShareRoutes(app, ctx)

  return { app, scoringQueue, storage }
}
