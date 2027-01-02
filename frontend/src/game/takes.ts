import { rateScene, type ScoringService, type Take } from '../services/scoring'
import type { Rating } from './machine'

export type TakeInput = Take & { video: Blob }

const retryDelays = [1000, 5000, 15_000]

function pause(ms: number, signal: AbortSignal) {
  return new Promise<void>(resolve => {
    if (signal.aborted) return resolve()
    const timer = setTimeout(done, ms)
    function done() {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    signal.addEventListener('abort', done)
  })
}

/** Scores takes behind the game. A take is never sent twice at the same time. */
export function createTakeScorer(scoring: ScoringService) {
  const running = new Map<string, Promise<Rating>>()
  const scored = new Map<string, Rating>()

  /** Joins the attempt that is already running, or starts a new one. */
  function rate(input: TakeInput, signal = new AbortController().signal): Promise<Rating> {
    const key = `${input.gameId}/${input.actorId}/${input.round}`
    const known = scored.get(key)
    if (known) return Promise.resolve(known)
    const current = running.get(key)
    if (current) return current
    const attempt = rateScene(scoring, input, signal).then(rating => {
      running.delete(key)
      if (!rating.failed) scored.set(key, rating)
      return rating
    })
    running.set(key, attempt)
    return attempt
  }

  return {
    rate,
    /** Tries again in the background, so a slow upload does not hold up the game or its final result. */
    async rateInBackground(input: TakeInput, signal: AbortSignal): Promise<Rating> {
      let rating = await rate(input, signal)
      for (const delay of retryDelays) {
        if (!rating.failed || signal.aborted) break
        await pause(delay, signal)
        if (signal.aborted) break
        rating = await rate(input, signal)
      }
      return rating
    },
  }
}
