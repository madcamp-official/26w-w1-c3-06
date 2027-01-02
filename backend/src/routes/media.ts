import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { performanceIdParamsSchema, signedMediaUrlResponseSchema } from '../contracts.js'
import { AppError, formatErrorBody } from '../errors.js'
import { parseByteRange } from '../media/range.js'
import { signMediaUrl, verifyMediaSignature, type MediaKind } from '../media/signing.js'
import { requireDeviceAuth, type RouteContext } from './context.js'

interface MediaPathRow {
  readonly media_path: string | null
  readonly media_mime: string | null
}

function getQueryStringParam(query: unknown, key: string): string | undefined {
  if (typeof query !== 'object' || query === null || !(key in query)) {
    return undefined
  }
  const value = (query as Record<string, unknown>)[key]
  return typeof value === 'string' ? value : undefined
}

async function handleSignMediaRequest(
  ctx: RouteContext,
  request: FastifyRequest,
  reply: FastifyReply,
  kind: MediaKind,
): Promise<FastifyReply> {
  const auth = await requireDeviceAuth(ctx, request)
  const params = performanceIdParamsSchema.parse(request.params)

  const pathColumn = kind === 'video' ? 'pf.video_path' : 'pf.thumbnail_path'
  const existsRes = await ctx.pool.query<{ id: string }>(
    `SELECT pf.id
     FROM performances pf
     JOIN players pl ON pl.id = pf.player_id
     JOIN games g ON g.id = pl.game_id
     WHERE pf.id = $1
       AND g.device_id = $2
       AND ${pathColumn} IS NOT NULL`,
    [params.performanceId, auth.deviceId],
  )
  if (existsRes.rows.length === 0) {
    throw new AppError(404, 'NOT_FOUND', kind === 'video' ? 'Video not found' : 'Thumbnail not found')
  }

  const signed = signMediaUrl({
    kind,
    performanceId: params.performanceId,
    secret: ctx.config.mediaUrlSecret,
    nowMs: ctx.now(),
  })
  return reply.status(200).send(signedMediaUrlResponseSchema.parse(signed))
}

export interface StreamMediaFileOptions {
  readonly relativePath: string
  readonly mimeType: string
  readonly cacheControl: string
}

export async function streamMediaFile(
  ctx: RouteContext,
  request: FastifyRequest,
  reply: FastifyReply,
  options: StreamMediaFileOptions,
): Promise<FastifyReply> {
  const fullPath = ctx.storage.resolvePath(options.relativePath)
  let fileSize: number
  try {
    const fileStat = await stat(fullPath)
    if (!fileStat.isFile()) {
      throw new AppError(404, 'NOT_FOUND', 'Media not found')
    }
    fileSize = fileStat.size
  } catch (err) {
    if (err instanceof AppError) {
      throw err
    }
    throw new AppError(404, 'NOT_FOUND', 'Media not found')
  }

  reply.header('Cache-Control', options.cacheControl)
  reply.header('X-Content-Type-Options', 'nosniff')
  reply.header('Accept-Ranges', 'bytes')

  const rangeHeader = typeof request.headers.range === 'string' ? request.headers.range : undefined
  const parsedRange = parseByteRange(rangeHeader, fileSize)

  if (parsedRange.kind === 'unsatisfiable') {
    reply.header('Content-Range', `bytes */${fileSize}`)
    return reply
      .status(416)
      .send(formatErrorBody('RANGE_NOT_SATISFIABLE', 'Requested byte range is not satisfiable'))
  }

  if (parsedRange.kind === 'partial') {
    const length = parsedRange.end - parsedRange.start + 1
    reply.header('Content-Type', options.mimeType)
    reply.header('Content-Range', `bytes ${parsedRange.start}-${parsedRange.end}/${fileSize}`)
    reply.header('Content-Length', String(length))
    return reply
      .status(206)
      .send(createReadStream(fullPath, { start: parsedRange.start, end: parsedRange.end }))
  }

  reply.header('Content-Type', options.mimeType)
  reply.header('Content-Length', String(fileSize))
  return reply.status(200).send(createReadStream(fullPath))
}

async function handleStreamSignedMedia(
  ctx: RouteContext,
  request: FastifyRequest,
  reply: FastifyReply,
  kind: MediaKind,
): Promise<FastifyReply> {
  const params = performanceIdParamsSchema.parse(request.params)
  const exp = getQueryStringParam(request.query, 'exp')
  const sig = getQueryStringParam(request.query, 'sig')

  const verification = verifyMediaSignature({
    kind,
    performanceId: params.performanceId,
    exp,
    sig,
    secret: ctx.config.mediaUrlSecret,
    nowMs: ctx.now(),
  })
  if (!verification.ok) {
    const message =
      verification.reason === 'expired'
        ? 'Signed media URL has expired'
        : 'Invalid media signature'
    throw new AppError(403, 'FORBIDDEN', message)
  }

  const querySql =
    kind === 'video'
      ? 'SELECT video_path AS media_path, video_mime AS media_mime FROM performances WHERE id = $1'
      : 'SELECT thumbnail_path AS media_path, thumbnail_mime AS media_mime FROM performances WHERE id = $1'

  const mediaRes = await ctx.pool.query<MediaPathRow>(querySql, [params.performanceId])
  const media = mediaRes.rows[0]
  if (!media || !media.media_path || !media.media_mime) {
    throw new AppError(404, 'NOT_FOUND', 'Media not found')
  }

  return streamMediaFile(ctx, request, reply, {
    relativePath: media.media_path,
    mimeType: media.media_mime,
    cacheControl: 'private',
  })
}

export function registerMediaRoutes(app: FastifyInstance, ctx: RouteContext): void {
  app.get('/api/performances/:performanceId/video', (request, reply) =>
    handleSignMediaRequest(ctx, request, reply, 'video'),
  )

  app.get('/api/performances/:performanceId/thumbnail', (request, reply) =>
    handleSignMediaRequest(ctx, request, reply, 'thumbnail'),
  )

  app.get('/api/media/performances/:performanceId/video', (request, reply) =>
    handleStreamSignedMedia(ctx, request, reply, 'video'),
  )

  app.get('/api/media/performances/:performanceId/thumbnail', (request, reply) =>
    handleStreamSignedMedia(ctx, request, reply, 'thumbnail'),
  )
}
