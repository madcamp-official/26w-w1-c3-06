import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { z } from 'zod'
import type { VideoMime } from '../src/media/validation.js'
import { GEMINI_PROMPT_VERSION } from '../src/scoring/gemini-prompts.js'
import type { GeminiEvaluation } from '../src/scoring/gemini-score.js'
import {
  DEFAULT_GEMINI_BASE_URL,
  DEFAULT_GEMINI_MODEL,
  GEMINI_RETRY_DELAY_MS,
  GEMINI_TIMEOUT_MS,
  GeminiScorer,
  type GeminiTokenUsage,
} from '../src/scoring/gemini-scorer.js'
import { computeWeightedScore, ScorerError, type WeightedScore } from '../src/scoring/scorer.js'

export const MAX_EVAL_CONCURRENCY = 4

export const evalManifestItemSchema = z.object({
  id: z.string().trim().min(1).optional(),
  videoPath: z.string().trim().min(1),
  videoMime: z.enum(['video/webm', 'video/mp4']).optional(),
  line: z.string().trim().min(1),
  emotion: z.string().trim().min(1),
  group: z.string().trim().min(1).optional(),
  actor: z.string().trim().min(1).optional(),
  sourceEmotion: z.string().trim().min(1).optional(),
  intensity: z.string().trim().min(1).optional(),
})

export const evalManifestSchema = z.array(evalManifestItemSchema).min(1)

export type EvalManifestItem = z.infer<typeof evalManifestItemSchema>

export interface ResolvedEvalItem {
  readonly id: string
  readonly videoPath: string
  readonly videoMime: VideoMime
  readonly line: string
  readonly emotion: string
  readonly group?: string
  readonly actor?: string
  readonly sourceEmotion?: string
  readonly intensity?: string
}

export interface EvalRecordSuccess {
  readonly id: string
  readonly group?: string
  readonly actor?: string
  readonly sourceEmotion?: string
  readonly intensity?: string
  readonly videoPath: string
  readonly line: string
  readonly emotion: string
  readonly model: string
  readonly promptVersion: string
  readonly run: number
  readonly status: 'ok'
  readonly durationMs: number
  readonly attempts: number
  readonly responseModelVersion: string | null
  readonly usage: GeminiTokenUsage
  readonly evaluation: GeminiEvaluation
  readonly raw: {
    readonly face: number
    readonly voice: number
    readonly acting: number
  }
  readonly weighted: Pick<WeightedScore, 'faceScore' | 'voiceScore' | 'actingScore' | 'score' | 'comment'>
}

export interface EvalRecordFailure {
  readonly id: string
  readonly group?: string
  readonly actor?: string
  readonly sourceEmotion?: string
  readonly intensity?: string
  readonly videoPath: string
  readonly line: string
  readonly emotion: string
  readonly model: string
  readonly promptVersion: string
  readonly run: number
  readonly status: 'error'
  readonly durationMs: number
  readonly attempts: number
  readonly error: string
}

export type EvalRecord = EvalRecordSuccess | EvalRecordFailure

export interface NumericStats {
  readonly count: number
  readonly mean: number
  readonly stdDev: number
  readonly min: number
  readonly max: number
  readonly range: number
}

export interface EvalItemSummary {
  readonly id: string
  readonly group?: string
  readonly emotion: string
  readonly totalRuns: number
  readonly okRuns: number
  readonly errorRuns: number
  readonly score: NumericStats | null
  readonly faceScore: NumericStats | null
  readonly voiceScore: NumericStats | null
  readonly actingScore: NumericStats | null
  readonly durationMs: NumericStats | null
  readonly totalTokens: number
}

export interface EvalRunSummary {
  readonly model: string
  readonly promptVersion: string
  readonly runs: number
  readonly outputPath: string
  readonly totalCalls: number
  readonly okCalls: number
  readonly errorCalls: number
  readonly totalPromptTokens: number
  readonly totalCandidatesTokens: number
  readonly totalThoughtsTokens: number
  readonly totalTokens: number
  readonly items: readonly EvalItemSummary[]
  readonly records: readonly EvalRecord[]
}

export interface EvalRunOptions {
  readonly inputPath: string
  readonly outputPath: string
  readonly apiKey: string
  readonly model: string
  readonly runs: number
  readonly concurrency: number
  readonly timeoutMs: number
  readonly maxRetries: number
  readonly retryDelayMs: number
  readonly delayMs?: number
  readonly baseUrl?: string
  readonly fetchImpl?: typeof fetch
  readonly onRecord?: (record: EvalRecord, completed: number, total: number) => void
}

const DAILY_QUOTA_PATTERNS = [
  /PerDay/i,
  /per\s+day/i,
  /daily\s+limit/i,
  /RequestsPerDay/i,
  /TokensPerDay/i,
]

function isDailyQuotaError(err: unknown): boolean {
  if (!(err instanceof ScorerError) || err.statusCode !== 429) {
    return false
  }
  return DAILY_QUOTA_PATTERNS.some((pattern) => pattern.test(err.message))
}

function inferVideoMime(filePath: string, explicit?: VideoMime): VideoMime {
  if (explicit) {
    return explicit
  }
  const ext = path.extname(filePath).toLowerCase()
  if (ext === '.webm') {
    return 'video/webm'
  }
  if (ext === '.mp4') {
    return 'video/mp4'
  }
  throw new Error(`Cannot infer videoMime from extension "${ext}" for ${filePath}; specify videoMime`)
}

export function computeNumericStats(values: readonly number[]): NumericStats | null {
  if (values.length === 0) {
    return null
  }
  let sum = 0
  let min = Number.POSITIVE_INFINITY
  let max = Number.NEGATIVE_INFINITY
  for (const v of values) {
    sum += v
    if (v < min) min = v
    if (v > max) max = v
  }
  const mean = sum / values.length
  let sqDiffSum = 0
  for (const v of values) {
    const diff = v - mean
    sqDiffSum += diff * diff
  }
  const stdDev = Math.sqrt(sqDiffSum / values.length)
  return {
    count: values.length,
    mean,
    stdDev,
    min,
    max,
    range: max - min,
  }
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) {
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
  })
}

async function scoreOnceWithTimeout(
  scorer: GeminiScorer,
  item: ResolvedEvalItem,
  timeoutMs: number,
) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort('timeout'), timeoutMs)
  timer.unref?.()
  try {
    return await scorer.scoreDetailed(
      {
        videoPath: item.videoPath,
        videoMime: item.videoMime,
        line: item.line,
        emotion: item.emotion,
      },
      controller.signal,
    )
  } finally {
    clearTimeout(timer)
  }
}

async function executeEvalCall(
  scorer: GeminiScorer,
  item: ResolvedEvalItem,
  run: number,
  options: Pick<EvalRunOptions, 'timeoutMs' | 'maxRetries' | 'retryDelayMs'>,
  backoffState: {
    rateLimitHits: number
    dailyQuotaError: string | null
  },
): Promise<EvalRecord> {
  const startedAt = Date.now()
  const baseFields = {
    id: item.id,
    ...(item.group !== undefined ? { group: item.group } : {}),
    ...(item.actor !== undefined ? { actor: item.actor } : {}),
    ...(item.sourceEmotion !== undefined ? { sourceEmotion: item.sourceEmotion } : {}),
    ...(item.intensity !== undefined ? { intensity: item.intensity } : {}),
    videoPath: item.videoPath,
    line: item.line,
    emotion: item.emotion,
    model: scorer.model,
    promptVersion: GEMINI_PROMPT_VERSION,
    run,
  }

  let attempts = 0
  for (let attempt = 0; attempt <= options.maxRetries; attempt++) {
    if (backoffState.dailyQuotaError !== null) {
      return {
        ...baseFields,
        status: 'error',
        durationMs: Math.max(0, Date.now() - startedAt),
        attempts,
        error: `Aborted due to daily quota limit: ${backoffState.dailyQuotaError}`,
      }
    }
    attempts = attempt + 1
    try {
      const detailed = await scoreOnceWithTimeout(scorer, item, options.timeoutMs)
      const weighted = computeWeightedScore(detailed.raw)
      return {
        ...baseFields,
        status: 'ok',
        durationMs: Math.max(0, Date.now() - startedAt),
        attempts,
        responseModelVersion: detailed.responseModelVersion,
        usage: detailed.usage,
        evaluation: detailed.evaluation,
        raw: {
          face: detailed.raw.face,
          voice: detailed.raw.voice,
          acting: detailed.raw.acting,
        },
        weighted: {
          faceScore: weighted.faceScore,
          voiceScore: weighted.voiceScore,
          actingScore: weighted.actingScore,
          score: weighted.score,
          comment: weighted.comment,
        },
      }
    } catch (err) {
      if (isDailyQuotaError(err)) {
        const msg = err instanceof Error ? err.message : String(err)
        backoffState.dailyQuotaError = msg
        return {
          ...baseFields,
          status: 'error',
          durationMs: Math.max(0, Date.now() - startedAt),
          attempts,
          error: msg,
        }
      }
      const is429 = err instanceof ScorerError && err.statusCode === 429
      if (is429) {
        backoffState.rateLimitHits += 1
      }
      const isRetryable = !(err instanceof ScorerError) || err.retryable
      if (!isRetryable || attempt >= options.maxRetries) {
        return {
          ...baseFields,
          status: 'error',
          durationMs: Math.max(0, Date.now() - startedAt),
          attempts,
          error: err instanceof Error ? err.message : String(err),
        }
      }
      const waitMs = is429
        ? Math.min(30_000, Math.max(options.retryDelayMs, 2_000) * 2 ** Math.min(backoffState.rateLimitHits - 1, 4))
        : options.retryDelayMs
      await sleep(waitMs)
    }
  }

  return {
    ...baseFields,
    status: 'error',
    durationMs: Math.max(0, Date.now() - startedAt),
    attempts,
    error: 'Exhausted retry attempts',
  }
}

export async function loadEvalManifest(inputPath: string): Promise<readonly ResolvedEvalItem[]> {
  const resolvedInputPath = path.resolve(inputPath)
  const manifestDir = path.dirname(resolvedInputPath)
  const rawText = await readFile(resolvedInputPath, 'utf8')
  const parsed = evalManifestSchema.parse(JSON.parse(rawText))

  const seenIds = new Set<string>()
  return parsed.map((entry, idx) => {
    const resolvedVideoPath = path.isAbsolute(entry.videoPath)
      ? entry.videoPath
      : path.resolve(manifestDir, entry.videoPath)
    const videoMime = inferVideoMime(resolvedVideoPath, entry.videoMime)
    const fallbackId = `${path.basename(resolvedVideoPath)}#${idx + 1}`
    let id = entry.id ?? fallbackId
    if (seenIds.has(id)) {
      id = `${id}#${idx + 1}`
    }
    seenIds.add(id)

    return {
      id,
      videoPath: resolvedVideoPath,
      videoMime,
      line: entry.line,
      emotion: entry.emotion,
      ...(entry.group !== undefined ? { group: entry.group } : {}),
      ...(entry.actor !== undefined ? { actor: entry.actor } : {}),
      ...(entry.sourceEmotion !== undefined ? { sourceEmotion: entry.sourceEmotion } : {}),
      ...(entry.intensity !== undefined ? { intensity: entry.intensity } : {}),
    }
  })
}

export async function runEvaluation(options: EvalRunOptions): Promise<EvalRunSummary> {
  if (!Number.isSafeInteger(options.runs) || options.runs < 1) {
    throw new Error('runs must be an integer >= 1')
  }
  if (
    !Number.isSafeInteger(options.concurrency) ||
    options.concurrency < 1 ||
    options.concurrency > MAX_EVAL_CONCURRENCY
  ) {
    throw new Error(`concurrency must be an integer between 1 and ${MAX_EVAL_CONCURRENCY}`)
  }

  const items = await loadEvalManifest(options.inputPath)
  const scorer = new GeminiScorer({
    apiKey: options.apiKey,
    model: options.model,
    baseUrl: options.baseUrl ?? DEFAULT_GEMINI_BASE_URL,
    fetchImpl: options.fetchImpl,
  })

  const outputPath = path.resolve(options.outputPath)
  await mkdir(path.dirname(outputPath), { recursive: true })
  await writeFile(outputPath, '', 'utf8')

  const jobs: Array<{ readonly item: ResolvedEvalItem; readonly run: number }> = []
  for (let run = 1; run <= options.runs; run++) {
    for (const item of items) {
      jobs.push({ item, run })
    }
  }

  const records: EvalRecord[] = []
  let nextIndex = 0
  let completed = 0
  let writeChain = Promise.resolve()
  const backoffState = { rateLimitHits: 0, dailyQuotaError: null as string | null }
  const baseDelayMs = Math.max(0, options.delayMs ?? 0)

  const worker = async (): Promise<void> => {
    while (true) {
      if (backoffState.dailyQuotaError !== null) {
        return
      }
      const idx = nextIndex
      if (idx >= jobs.length) {
        return
      }
      nextIndex += 1
      const job = jobs[idx]!
      const record = await executeEvalCall(scorer, job.item, job.run, options, backoffState)
      records.push(record)
      completed += 1
      const line = `${JSON.stringify(record)}\n`
      writeChain = writeChain.then(() => appendFile(outputPath, line, 'utf8'))
      await writeChain
      options.onRecord?.(record, completed, jobs.length)
      if (backoffState.dailyQuotaError !== null) {
        return
      }
      const pacingMs =
        baseDelayMs + (backoffState.rateLimitHits > 0 ? Math.min(10_000, backoffState.rateLimitHits * 1_500) : 0)
      if (pacingMs > 0) {
        await sleep(pacingMs)
      }
    }
  }

  const workerCount = Math.min(options.concurrency, jobs.length)
  await Promise.all(Array.from({ length: workerCount }, () => worker()))
  await writeChain

  const byId = new Map<string, EvalRecord[]>()
  for (const record of records) {
    const bucket = byId.get(record.id) ?? []
    bucket.push(record)
    byId.set(record.id, bucket)
  }

  let okCalls = 0
  let errorCalls = 0
  let totalPromptTokens = 0
  let totalCandidatesTokens = 0
  let totalThoughtsTokens = 0
  let totalTokens = 0

  for (const record of records) {
    if (record.status === 'ok') {
      okCalls += 1
      totalPromptTokens += record.usage.promptTokenCount ?? 0
      totalCandidatesTokens += record.usage.candidatesTokenCount ?? 0
      totalThoughtsTokens += record.usage.thoughtsTokenCount ?? 0
      totalTokens += record.usage.totalTokenCount ?? 0
    } else {
      errorCalls += 1
    }
  }

  const itemSummaries: EvalItemSummary[] = items.map((item) => {
    const itemRecords = byId.get(item.id) ?? []
    const okRecords = itemRecords.filter((r): r is EvalRecordSuccess => r.status === 'ok')
    return {
      id: item.id,
      ...(item.group !== undefined ? { group: item.group } : {}),
      emotion: item.emotion,
      totalRuns: itemRecords.length,
      okRuns: okRecords.length,
      errorRuns: itemRecords.length - okRecords.length,
      score: computeNumericStats(okRecords.map((r) => r.weighted.score)),
      faceScore: computeNumericStats(okRecords.map((r) => r.weighted.faceScore)),
      voiceScore: computeNumericStats(okRecords.map((r) => r.weighted.voiceScore)),
      actingScore: computeNumericStats(okRecords.map((r) => r.weighted.actingScore)),
      durationMs: computeNumericStats(okRecords.map((r) => r.durationMs)),
      totalTokens: okRecords.reduce((acc, r) => acc + (r.usage.totalTokenCount ?? 0), 0),
    }
  })

  return {
    model: scorer.model,
    promptVersion: GEMINI_PROMPT_VERSION,
    runs: options.runs,
    outputPath,
    totalCalls: records.length,
    okCalls,
    errorCalls,
    totalPromptTokens,
    totalCandidatesTokens,
    totalThoughtsTokens,
    totalTokens,
    items: itemSummaries,
    records,
  }
}

function fmt(value: number, digits = 1): string {
  return value.toFixed(digits)
}

export function formatEvalSummaryTable(summary: EvalRunSummary): string {
  const lines: string[] = []
  lines.push(`Model: ${summary.model} (prompt: ${summary.promptVersion})`)
  lines.push(
    `Calls: ${summary.okCalls}/${summary.totalCalls} ok (${summary.errorCalls} errors), runs=${summary.runs}`,
  )
  lines.push(
    `Tokens: total=${summary.totalTokens} (prompt=${summary.totalPromptTokens}, candidates=${summary.totalCandidatesTokens}, thoughts=${summary.totalThoughtsTokens})`,
  )
  lines.push(`JSONL: ${summary.outputPath}`)
  lines.push('')
  lines.push(
    'ID | Emotion | OK/N | Mean | StdDev | Range (Min-Max) | Face/Voice/Acting | AvgMs',
  )
  lines.push('--- | --- | --- | --- | --- | --- | --- | ---')

  for (const item of summary.items) {
    if (!item.score || !item.faceScore || !item.voiceScore || !item.actingScore || !item.durationMs) {
      lines.push(`${item.id} | ${item.emotion} | ${item.okRuns}/${item.totalRuns} | - | - | - | - | -`)
      continue
    }
    const rangeStr = `${fmt(item.score.range, 0)} (${item.score.min}-${item.score.max})`
    const subScores = `${fmt(item.faceScore.mean)}/${fmt(item.voiceScore.mean)}/${fmt(item.actingScore.mean)}`
    lines.push(
      `${item.id} | ${item.emotion} | ${item.okRuns}/${item.totalRuns} | ${fmt(item.score.mean)} | ${fmt(item.score.stdDev)} | ${rangeStr} | ${subScores} | ${Math.round(item.durationMs.mean)}`,
    )
  }

  const groups = new Map<string, number[]>()
  for (const record of summary.records) {
    if (record.status === 'ok' && record.group) {
      const list = groups.get(record.group) ?? []
      list.push(record.weighted.score)
      groups.set(record.group, list)
    }
  }
  if (groups.size > 0) {
    lines.push('')
    lines.push('Group Summary:')
    for (const [group, scores] of groups) {
      const stats = computeNumericStats(scores)
      if (stats) {
        lines.push(
          `  ${group}: n=${stats.count}, mean=${fmt(stats.mean)}, stdDev=${fmt(stats.stdDev)}, range=${fmt(stats.range, 0)} (${stats.min}-${stats.max})`,
        )
      }
    }
  }

  return lines.join('\n')
}

function parsePositiveInt(name: string, raw: string | undefined, defaultValue: number): number {
  if (raw === undefined) {
    return defaultValue
  }
  if (!/^\d+$/.test(raw)) {
    throw new Error(`${name} must be a non-negative integer`)
  }
  const value = Number(raw)
  if (!Number.isSafeInteger(value)) {
    throw new Error(`${name} must be a safe integer`)
  }
  return value
}

function printUsage(): void {
  console.log(`Usage:
  tsx scripts/eval-gemini.ts --input <manifest.json> [options]

Options:
  -i, --input <path>        Path to JSON manifest array (required)
  -m, --model <id>          Gemini model ID (default: GEMINI_MODEL or ${DEFAULT_GEMINI_MODEL})
  -r, --runs <n>            Repetitions per manifest item (default: 1)
  -o, --out <path>          Output JSONL file path (default: ./eval-<model>-<timestamp>.jsonl)
  -c, --concurrency <1..4>  Max concurrent API calls, up to 4 (default: 4)
  --timeout-ms <ms>         Per-attempt timeout in ms (default: ${GEMINI_TIMEOUT_MS})
  --retries <n>             Max retries for retryable errors (default: 1)
  --retry-delay-ms <ms>     Retry backoff delay in ms (default: ${GEMINI_RETRY_DELAY_MS})
  --delay-ms <ms>           Delay between requests per worker in ms (default: 0)
  --base-url <url>          Override Gemini API base URL
  -h, --help                Show this help message

Environment:
  GEMINI_API_KEY            Required Gemini API key (never logged or written to output)`)
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      input: { type: 'string', short: 'i' },
      model: { type: 'string', short: 'm' },
      runs: { type: 'string', short: 'r' },
      out: { type: 'string', short: 'o' },
      concurrency: { type: 'string', short: 'c' },
      'timeout-ms': { type: 'string' },
      retries: { type: 'string' },
      'retry-delay-ms': { type: 'string' },
      'delay-ms': { type: 'string' },
      'base-url': { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
    strict: true,
  })

  if (values.help) {
    printUsage()
    return
  }

  if (!values.input) {
    printUsage()
    throw new Error('--input is required')
  }

  const apiKey = process.env.GEMINI_API_KEY?.trim() ?? ''
  if (apiKey.length === 0) {
    throw new Error('GEMINI_API_KEY environment variable is required')
  }

  const model = values.model?.trim() || process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL
  const runs = parsePositiveInt('--runs', values.runs, 1)
  const concurrency = parsePositiveInt('--concurrency', values.concurrency, MAX_EVAL_CONCURRENCY)
  const timeoutMs = parsePositiveInt('--timeout-ms', values['timeout-ms'], GEMINI_TIMEOUT_MS)
  const maxRetries = parsePositiveInt('--retries', values.retries, 1)
  const retryDelayMs = parsePositiveInt('--retry-delay-ms', values['retry-delay-ms'], GEMINI_RETRY_DELAY_MS)
  const delayMs = parsePositiveInt('--delay-ms', values['delay-ms'], 0)

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-')
  const outputPath = values.out ?? path.resolve(`eval-${model}-${timestamp}.jsonl`)

  const summary = await runEvaluation({
    inputPath: values.input,
    outputPath,
    apiKey,
    model,
    runs,
    concurrency,
    timeoutMs,
    maxRetries,
    retryDelayMs,
    delayMs,
    baseUrl: values['base-url'],
    onRecord(record, completed, total) {
      const statusText =
        record.status === 'ok'
          ? `score=${record.weighted.score} (${record.durationMs}ms)`
          : `ERROR (${record.error})`
      process.stderr.write(`[${completed}/${total}] ${record.id} run#${record.run}: ${statusText}\n`)
    },
  })

  console.log(formatEvalSummaryTable(summary))
}

const isEntrypoint =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href

if (isEntrypoint) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err))
    process.exitCode = 1
  })
}
