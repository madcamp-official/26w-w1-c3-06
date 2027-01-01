import type { ScorerKind } from '../contracts.js'
import type { VideoMime } from '../media/validation.js'

const MAX_COMMENT_LENGTH = 35

export interface ScorerErrorOptions {
  readonly retryable: boolean
  readonly statusCode?: number
  readonly cause?: unknown
}

export class ScorerError extends Error {
  readonly retryable: boolean
  readonly statusCode?: number

  constructor(message: string, options: ScorerErrorOptions) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined)
    this.name = 'ScorerError'
    this.retryable = options.retryable
    this.statusCode = options.statusCode
  }
}

export interface ScorerInput {
  readonly videoPath: string
  readonly videoMime: VideoMime
  readonly line: string
  readonly emotion: string
}

export interface RawScoreResult {
  readonly face: number
  readonly voice: number
  readonly acting: number
  readonly comment: string
  readonly model: string
  readonly promptVersion: string
}

export interface WeightedScore {
  readonly faceScore: number
  readonly voiceScore: number
  readonly actingScore: number
  readonly score: number
  readonly comment: string
  readonly model: string
  readonly promptVersion: string
}

export interface Scorer {
  readonly kind: ScorerKind
  score(input: ScorerInput, signal: AbortSignal): Promise<RawScoreResult>
}

function assertScoreRange(name: string, value: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 10) {
    throw new Error(`Invalid ${name} score: expected a finite number in [0, 10]`)
  }
  return value
}

export function computeWeightedScore(raw: RawScoreResult): WeightedScore {
  const face = assertScoreRange('face', raw.face)
  const voice = assertScoreRange('voice', raw.voice)
  const acting = assertScoreRange('acting', raw.acting)

  const trimmedComment = typeof raw.comment === 'string' ? raw.comment.trim() : ''
  if (trimmedComment.length === 0) {
    throw new Error('Scorer returned an empty comment')
  }
  const comment = Array.from(trimmedComment).slice(0, MAX_COMMENT_LENGTH).join('')

  const model = typeof raw.model === 'string' ? raw.model.trim() : ''
  const promptVersion = typeof raw.promptVersion === 'string' ? raw.promptVersion.trim() : ''
  if (model.length === 0 || promptVersion.length === 0) {
    throw new Error('Scorer returned empty model metadata')
  }

  const faceScore = Math.round(face * 5)
  const voiceScore = Math.round(voice * 3)
  const actingScore = Math.round(acting * 2)

  return {
    faceScore,
    voiceScore,
    actingScore,
    score: faceScore + voiceScore + actingScore,
    comment,
    model,
    promptVersion,
  }
}
