import type { RawScoreResult, Scorer, ScorerInput } from './scorer.js'

const DEFAULT_MIN_DELAY_MS = 2000
const DEFAULT_MAX_DELAY_MS = 5000

const MOCK_COMMENTS = [
  '눈빛과 억양에서 감정이 진하게 전해졌어요.',
  '대사 호흡이 자연스럽고 표정이 살아 있어요.',
  '감정선 몰입도가 돋보이는 인상적인 연기예요.',
  '목소리 톤과 제스처가 장면에 잘 어울려요.',
  '짧은 순간에도 분위기를 확실히 잡아냈어요.',
  '표정 변화가 섬세하고 대사 전달력이 좋아요.',
] as const

export interface MockScorerOptions {
  readonly minDelayMs?: number
  readonly maxDelayMs?: number
  readonly handler?: (input: ScorerInput, signal: AbortSignal) => Promise<RawScoreResult>
}

function abortError(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) {
    return signal.reason
  }
  return new Error(typeof signal.reason === 'string' ? signal.reason : 'Scoring aborted')
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(abortError(signal))
  }
  if (ms <= 0) {
    return Promise.resolve()
  }
  return new Promise((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(abortError(signal))
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    timer.unref?.()
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

function randomInt(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min
}

export class MockScorer implements Scorer {
  readonly kind = 'mock' as const
  private readonly minDelayMs: number
  private readonly maxDelayMs: number
  private readonly handler?: (input: ScorerInput, signal: AbortSignal) => Promise<RawScoreResult>

  constructor(options: MockScorerOptions = {}) {
    const min = options.minDelayMs ?? DEFAULT_MIN_DELAY_MS
    const max = options.maxDelayMs ?? Math.max(min, DEFAULT_MAX_DELAY_MS)
    this.minDelayMs = Math.max(0, min)
    this.maxDelayMs = Math.max(this.minDelayMs, max)
    this.handler = options.handler
  }

  async score(input: ScorerInput, signal: AbortSignal): Promise<RawScoreResult> {
    if (this.handler) {
      return this.handler(input, signal)
    }

    const delayMs = randomInt(this.minDelayMs, this.maxDelayMs)
    await sleepAbortable(delayMs, signal)

    const commentIndex = randomInt(0, MOCK_COMMENTS.length - 1)
    const comment = MOCK_COMMENTS[commentIndex] ?? MOCK_COMMENTS[0]

    return {
      face: randomInt(5, 10),
      voice: randomInt(5, 10),
      acting: randomInt(5, 10),
      comment,
      model: 'mock-v1',
      promptVersion: 'v1',
    }
  }
}
