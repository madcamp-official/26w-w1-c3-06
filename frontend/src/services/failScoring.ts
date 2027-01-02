import type { ScoringService } from './scoring'

/** Development aid: every first-round take fails until the automatic attempts run out, so the manual retry is the one that works. */
const automaticAttempts = 5

export function failFirstRound(service: ScoringService): ScoringService {
  const attempts = new Map<string, number>()
  return {
    ...service,
    async score(input, signal) {
      const key = `${input.gameId}/${input.actorId}`
      const attempt = (attempts.get(key) ?? 0) + 1
      if (input.round === 0 && attempt <= automaticAttempts) {
        attempts.set(key, attempt)
        throw new Error('Scoring failed on purpose (?failScoring=1)')
      }
      return service.score(input, signal)
    },
  }
}
