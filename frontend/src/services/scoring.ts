import type { Emotion } from '../game/emotions'
import { failedRating, type Actor, type Rating } from '../game/machine'

export interface GameStart {
  id: string
  line: string
  emotions: readonly Emotion[]
  actors: readonly Actor[]
}

export interface Take {
  gameId: string
  actorId: string
  round: number
  line: string
  emotion: Emotion
}

export interface ScoringService {
  /** How long one take may wait for its score. */
  timeoutMs?: number
  /** Runs once the line and emotions are drawn, before the first take. */
  begin?(game: GameStart): Promise<void>
  score(input: Take & { video: Blob }, signal: AbortSignal): Promise<Rating>
  /** Reports a take that has no recording. */
  missing?(take: Take): Promise<void>
}

const comments = [
  '표정의 변화가 인상적이었어요.',
  '대사의 리듬이 자연스러웠어요.',
  '마지막까지 감정이 이어졌어요.',
  '시선으로 장면의 분위기를 살렸어요.',
]

// Placeholder only: randomized feedback without AI or video analysis.
export const mockScoringService: ScoringService = {
  score(_input, signal) {
    return new Promise((resolve, reject) => {
      if (signal.aborted) {
        reject(signal.reason)
        return
      }
      const abort = () => {
        clearTimeout(timer)
        reject(signal.reason)
      }
      const timer = window.setTimeout(() => {
        signal.removeEventListener('abort', abort)
        resolve({
          score: 55 + Math.floor(Math.random() * 46),
          comment: comments[Math.floor(Math.random() * comments.length)],
        })
      }, 1000 + Math.random() * 2000)
      signal.addEventListener('abort', abort, { once: true })
    })
  },
}

export async function rateScene(
  service: ScoringService,
  input: Parameters<ScoringService['score']>[0],
  signal: AbortSignal,
  timeoutMs = service.timeoutMs ?? 6000,
): Promise<Rating> {
  const controller = new AbortController()
  const abort = () => controller.abort(signal.reason)
  signal.addEventListener('abort', abort, { once: true })
  if (signal.aborted) abort()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const timeout = new Promise<Rating>(resolve => {
      timer = setTimeout(() => {
        resolve(failedRating)
        controller.abort()
      }, timeoutMs)
    })
    const rating = await Promise.race([service.score(input, controller.signal), timeout])
    if (rating === failedRating || !Number.isFinite(rating.score) || typeof rating.comment !== 'string') return failedRating
    return {
      score: Math.max(0, Math.min(100, Math.round(rating.score))),
      comment: Array.from(rating.comment).slice(0, 35).join(''),
    }
  } catch {
    return failedRating
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
  }
}
