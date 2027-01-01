import { readFile } from 'node:fs/promises'
import { z } from 'zod'
import {
  buildGeminiUserPayload,
  GEMINI_PROMPT_VERSION,
  GEMINI_SYSTEM_PROMPT,
} from './gemini-prompts.js'
import {
  computeGeminiScores,
  GEMINI_RESPONSE_JSON_SCHEMA,
  geminiEvaluationSchema,
  type GeminiEvaluation,
} from './gemini-score.js'
import { ScorerError, type RawScoreResult, type Scorer, type ScorerInput } from './scorer.js'

export const DEFAULT_GEMINI_MODEL = 'gemini-4-hydrogen' as const
export const DEFAULT_GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com' as const
export const GEMINI_VIDEO_FPS = 5 as const
export const GEMINI_TIMEOUT_MS = 20_000 as const
export const GEMINI_RETRY_DELAY_MS = 1_000 as const

const MAX_ERROR_DETAIL_CHARS = 500
const LONG_BASE64_PATTERN = /[A-Za-z0-9+/=]{128,}/g

const geminiPartSchema = z.object({
  text: z.string().optional(),
  thought: z.boolean().optional(),
})

const geminiCandidateSchema = z.object({
  content: z
    .object({
      parts: z.array(geminiPartSchema).optional(),
    })
    .optional(),
  finishReason: z.string().optional(),
})

const geminiModalityTokenCountSchema = z.object({
  modality: z.string(),
  tokenCount: z.number().int().nonnegative(),
})

const geminiUsageMetadataSchema = z.object({
  promptTokenCount: z.number().int().nonnegative().optional(),
  candidatesTokenCount: z.number().int().nonnegative().optional(),
  thoughtsTokenCount: z.number().int().nonnegative().optional(),
  totalTokenCount: z.number().int().nonnegative().optional(),
  promptTokensDetails: z.array(geminiModalityTokenCountSchema).optional(),
})

const geminiApiResponseSchema = z.object({
  candidates: z.array(geminiCandidateSchema).optional(),
  promptFeedback: z
    .object({
      blockReason: z.string().optional(),
    })
    .optional(),
  usageMetadata: geminiUsageMetadataSchema.optional(),
  modelVersion: z.string().optional(),
})

const geminiErrorEnvelopeSchema = z.object({
  error: z
    .object({
      status: z.string().optional(),
      message: z.string().optional(),
    })
    .optional(),
})

export interface GeminiScorerOptions {
  readonly apiKey: string
  readonly model?: string
  readonly baseUrl?: string
  readonly fetchImpl?: typeof fetch
}

export interface GeminiModalityTokenCount {
  readonly modality: string
  readonly tokenCount: number
}

export interface GeminiTokenUsage {
  readonly promptTokenCount: number | null
  readonly candidatesTokenCount: number | null
  readonly thoughtsTokenCount: number | null
  readonly totalTokenCount: number | null
  readonly promptTokensDetails?: readonly GeminiModalityTokenCount[]
}

export interface GeminiScoreDetailedResult {
  readonly raw: RawScoreResult
  readonly evaluation: GeminiEvaluation
  readonly usage: GeminiTokenUsage
  readonly durationMs: number
  readonly responseModelVersion: string | null
}

function sanitizeErrorText(text: string, apiKey: string): string {
  let cleaned = text
  if (apiKey.length > 0) {
    cleaned = cleaned.split(apiKey).join('[REDACTED]')
    const encodedKey = encodeURIComponent(apiKey)
    if (encodedKey !== apiKey) {
      cleaned = cleaned.split(encodedKey).join('[REDACTED]')
    }
  }
  cleaned = cleaned.replace(LONG_BASE64_PATTERN, '[REDACTED_DATA]')
  cleaned = cleaned.replace(/\s+/g, ' ').trim()
  if (cleaned.length > MAX_ERROR_DETAIL_CHARS) {
    return `${cleaned.slice(0, MAX_ERROR_DETAIL_CHARS - 3)}...`
  }
  return cleaned
}

function isRetryableHttpStatus(status: number): boolean {
  return status === 429 || (status >= 500 && status <= 599)
}

function abortToError(signal: AbortSignal, apiKey: string): ScorerError {
  const reason = signal.reason
  const rawMessage =
    reason instanceof Error
      ? reason.message
      : typeof reason === 'string'
        ? reason
        : 'Gemini scoring aborted'
  const message = sanitizeErrorText(rawMessage, apiKey) || 'Gemini scoring aborted'
  return new ScorerError(message, {
    retryable: reason === 'timeout',
  })
}

function extractHttpErrorDetail(bodyText: string, apiKey: string): string {
  if (!bodyText.trim()) {
    return ''
  }
  try {
    const parsed = geminiErrorEnvelopeSchema.safeParse(JSON.parse(bodyText))
    if (parsed.success && parsed.data.error) {
      const parts = [parsed.data.error.status, parsed.data.error.message].filter(
        (part): part is string => typeof part === 'string' && part.trim().length > 0,
      )
      if (parts.length > 0) {
        return `: ${sanitizeErrorText(parts.join(' - '), apiKey)}`
      }
    }
  } catch {
    // Non-JSON upstream error body; fall back to sanitized text below.
  }
  const sanitized = sanitizeErrorText(bodyText, apiKey)
  return sanitized.length > 0 ? `: ${sanitized}` : ''
}

function formatZodIssues(error: z.ZodError): string {
  return error.issues
    .slice(0, 3)
    .map((issue) => (issue.path.length > 0 ? `${issue.path.join('.')}: ${issue.message}` : issue.message))
    .join('; ')
}

export class GeminiScorer implements Scorer {
  readonly kind = 'gemini' as const
  readonly model: string
  private readonly apiKey: string
  private readonly baseUrl: string
  private readonly fetchImpl: typeof fetch

  constructor(options: GeminiScorerOptions) {
    const apiKey = options.apiKey.trim()
    if (apiKey.length === 0) {
      throw new Error('GeminiScorer requires a non-empty API key')
    }
    const model = (options.model ?? DEFAULT_GEMINI_MODEL).trim()
    if (model.length === 0) {
      throw new Error('GeminiScorer requires a non-empty model name')
    }
    const baseUrl = (options.baseUrl ?? DEFAULT_GEMINI_BASE_URL).trim().replace(/\/+$/, '')
    if (baseUrl.length === 0) {
      throw new Error('GeminiScorer requires a non-empty baseUrl')
    }
    this.apiKey = apiKey
    this.model = model
    this.baseUrl = baseUrl
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch
  }

  async score(input: ScorerInput, signal: AbortSignal): Promise<RawScoreResult> {
    const detailed = await this.scoreDetailed(input, signal)
    return detailed.raw
  }

  async scoreDetailed(input: ScorerInput, signal: AbortSignal): Promise<GeminiScoreDetailedResult> {
    const startedAt = Date.now()
    if (signal.aborted) {
      throw abortToError(signal, this.apiKey)
    }

    let videoBytes: Buffer
    try {
      videoBytes = await readFile(input.videoPath, { signal })
    } catch (err) {
      if (signal.aborted) {
        throw abortToError(signal, this.apiKey)
      }
      const message = err instanceof Error ? sanitizeErrorText(err.message, this.apiKey) : 'Failed to read video file'
      throw new ScorerError(`Failed to read video file: ${message}`, { retryable: false })
    }

    if (videoBytes.length === 0) {
      throw new ScorerError('Video file is empty', { retryable: false })
    }

    const requestBody = {
      store: false,
      systemInstruction: {
        parts: [{ text: GEMINI_SYSTEM_PROMPT }],
      },
      contents: [
        {
          role: 'user',
          parts: [
            {
              inlineData: {
                mimeType: input.videoMime,
                data: videoBytes.toString('base64'),
              },
              mediaProcessing: 'STATIC',
              videoMetadata: {
                fps: GEMINI_VIDEO_FPS,
              },
            },
            {
              text: JSON.stringify(
                buildGeminiUserPayload({ line: input.line, emotion: input.emotion }),
              ),
            },
          ],
        },
      ],
      generationConfig: {
        thinkingConfig: {
          thinkingLevel: 'LOW',
        },
        responseMimeType: 'application/json',
        responseJsonSchema: GEMINI_RESPONSE_JSON_SCHEMA,
      },
    }

    const endpoint = `${this.baseUrl}/v1beta/models/${encodeURIComponent(this.model)}:generateContent`

    let response: Response
    try {
      response = await this.fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-goog-api-key': this.apiKey,
        },
        body: JSON.stringify(requestBody),
        signal,
      })
    } catch (err) {
      if (signal.aborted) {
        throw abortToError(signal, this.apiKey)
      }
      const detail = err instanceof Error ? sanitizeErrorText(err.message, this.apiKey) : 'network error'
      throw new ScorerError(`Gemini API request failed: ${detail}`, { retryable: true })
    }

    if (!response.ok) {
      let errorBodyText = ''
      try {
        errorBodyText = await response.text()
      } catch {
        errorBodyText = ''
      }
      const detail = extractHttpErrorDetail(errorBodyText, this.apiKey)
      throw new ScorerError(`Gemini API returned HTTP ${response.status}${detail}`, {
        retryable: isRetryableHttpStatus(response.status),
        statusCode: response.status,
      })
    }

    let rawBodyText: string
    try {
      rawBodyText = await response.text()
    } catch (err) {
      if (signal.aborted) {
        throw abortToError(signal, this.apiKey)
      }
      const detail = err instanceof Error ? sanitizeErrorText(err.message, this.apiKey) : 'read error'
      throw new ScorerError(`Failed to read Gemini API response: ${detail}`, { retryable: true })
    }

    let rawEnvelope: unknown
    try {
      rawEnvelope = JSON.parse(rawBodyText)
    } catch {
      throw new ScorerError('Gemini API returned invalid JSON envelope', { retryable: false })
    }

    const envelopeResult = geminiApiResponseSchema.safeParse(rawEnvelope)
    if (!envelopeResult.success) {
      throw new ScorerError(
        `Gemini API response failed envelope validation: ${formatZodIssues(envelopeResult.error)}`,
        { retryable: false },
      )
    }

    const envelope = envelopeResult.data
    const blockReason = envelope.promptFeedback?.blockReason?.trim()
    if (blockReason) {
      throw new ScorerError(`Gemini prompt blocked: ${blockReason}`, { retryable: false })
    }

    const candidate = envelope.candidates?.[0]
    if (!candidate) {
      throw new ScorerError('Gemini API returned no candidates', { retryable: false })
    }

    if (candidate.finishReason !== 'STOP') {
      throw new ScorerError(
        `Gemini candidate finished with non-STOP reason: ${candidate.finishReason ?? 'UNKNOWN'}`,
        { retryable: false },
      )
    }

    const textParts = (candidate.content?.parts ?? [])
      .filter((part) => part.thought !== true && typeof part.text === 'string')
      .map((part) => part.text as string)
    const responseText = textParts.join('').trim()
    if (responseText.length === 0) {
      throw new ScorerError('Gemini API returned empty response text', { retryable: false })
    }

    let parsedEvaluation: unknown
    try {
      parsedEvaluation = JSON.parse(responseText)
    } catch {
      throw new ScorerError('Gemini response text is not valid JSON', { retryable: false })
    }

    const evaluationResult = geminiEvaluationSchema.safeParse(parsedEvaluation)
    if (!evaluationResult.success) {
      throw new ScorerError(
        `Gemini evaluation failed schema validation: ${formatZodIssues(evaluationResult.error)}`,
        { retryable: false },
      )
    }

    const evaluation = evaluationResult.data
    const scores = computeGeminiScores(evaluation)
    const durationMs = Math.max(0, Date.now() - startedAt)

    return {
      raw: {
        face: scores.face,
        voice: scores.voice,
        acting: scores.acting,
        comment: evaluation.comment,
        model: this.model,
        promptVersion: GEMINI_PROMPT_VERSION,
      },
      evaluation,
      usage: {
        promptTokenCount: envelope.usageMetadata?.promptTokenCount ?? null,
        candidatesTokenCount: envelope.usageMetadata?.candidatesTokenCount ?? null,
        thoughtsTokenCount: envelope.usageMetadata?.thoughtsTokenCount ?? null,
        totalTokenCount: envelope.usageMetadata?.totalTokenCount ?? null,
        ...(envelope.usageMetadata?.promptTokensDetails !== undefined
          ? { promptTokensDetails: envelope.usageMetadata.promptTokensDetails }
          : {}),
      },
      durationMs,
      responseModelVersion: envelope.modelVersion ?? null,
    }
  }
}
