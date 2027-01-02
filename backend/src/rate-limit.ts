import { AppError } from './errors.js'

export interface RateLimitRule {
  readonly max: number
  readonly windowMs: number
}

export interface RateLimitCheckResult {
  readonly allowed: boolean
  readonly retryAfterSec: number
}

interface RateLimitBucket {
  count: number
  resetAt: number
}

const FIFTEEN_MINUTES_MS = 15 * 60 * 1000
const DEFAULT_PRUNE_INTERVAL_MS = 60 * 1000

export const DEFAULT_RATE_LIMITS = {
  'devices:ip': { max: 200, windowMs: FIFTEEN_MINUTES_MS },
  'games:ip': { max: 300, windowMs: FIFTEEN_MINUTES_MS },
  'games:device': { max: 30, windowMs: FIFTEEN_MINUTES_MS },
  'uploads:ip': { max: 4000, windowMs: FIFTEEN_MINUTES_MS },
  'uploads:device': { max: 120, windowMs: FIFTEEN_MINUTES_MS },
  'rescore:ip': { max: 300, windowMs: FIFTEEN_MINUTES_MS },
  'rescore:device': { max: 30, windowMs: FIFTEEN_MINUTES_MS },
  'shares:ip': { max: 600, windowMs: FIFTEEN_MINUTES_MS },
  'shares:device': { max: 60, windowMs: FIFTEEN_MINUTES_MS },
  'photos:ip': { max: 2000, windowMs: FIFTEEN_MINUTES_MS },
  'photos:device': { max: 120, windowMs: FIFTEEN_MINUTES_MS },
} as const satisfies Record<string, RateLimitRule>

export type RateLimitScope = keyof typeof DEFAULT_RATE_LIMITS
export type RateLimitConfig = Record<RateLimitScope, RateLimitRule>

export class RateLimitError extends AppError {
  readonly retryAfterSec: number

  constructor(retryAfterSec: number) {
    super(429, 'RATE_LIMITED', `Rate limit exceeded. Retry after ${retryAfterSec} seconds`)
    this.name = 'RateLimitError'
    this.retryAfterSec = retryAfterSec
  }
}

export class RateLimiter {
  private readonly buckets = new Map<string, RateLimitBucket>()
  private readonly pruneIntervalMs: number
  private nextPruneAt: number | null = null

  constructor(options?: { readonly pruneIntervalMs?: number }) {
    this.pruneIntervalMs = options?.pruneIntervalMs ?? DEFAULT_PRUNE_INTERVAL_MS
  }

  get size(): number {
    return this.buckets.size
  }

  prune(now = Date.now()): number {
    let removed = 0
    for (const [bucketKey, bucket] of this.buckets) {
      if (now >= bucket.resetAt) {
        this.buckets.delete(bucketKey)
        removed += 1
      }
    }
    this.nextPruneAt = now + this.pruneIntervalMs
    return removed
  }

  check(
    scope: string,
    key: string,
    rule: RateLimitRule,
    now = Date.now(),
  ): RateLimitCheckResult {
    if (this.nextPruneAt === null) {
      this.nextPruneAt = now + this.pruneIntervalMs
    } else if (now >= this.nextPruneAt) {
      this.prune(now)
    }

    const bucketKey = `${scope}\0${key}`
    const existing = this.buckets.get(bucketKey)

    if (!existing || now >= existing.resetAt) {
      const resetAt = now + rule.windowMs
      if (rule.max <= 0) {
        this.buckets.set(bucketKey, { count: 0, resetAt })
        return {
          allowed: false,
          retryAfterSec: Math.max(1, Math.ceil(rule.windowMs / 1000)),
        }
      }
      this.buckets.set(bucketKey, { count: 1, resetAt })
      return { allowed: true, retryAfterSec: 0 }
    }

    if (existing.count >= rule.max) {
      return {
        allowed: false,
        retryAfterSec: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
      }
    }

    existing.count += 1
    return { allowed: true, retryAfterSec: 0 }
  }

  assertAllowed(scope: string, key: string, rule: RateLimitRule, now = Date.now()): void {
    const result = this.check(scope, key, rule, now)
    if (!result.allowed) {
      throw new RateLimitError(result.retryAfterSec)
    }
  }
}
