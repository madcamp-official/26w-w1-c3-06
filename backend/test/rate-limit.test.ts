import { describe, expect, it } from 'vitest'
import { AppError } from '../src/errors.js'
import { DEFAULT_RATE_LIMITS, RateLimitError, RateLimiter } from '../src/rate-limit.js'

describe('RateLimiter', () => {
  it('enforces per-IP and per-device limits independently', () => {
    const limiter = new RateLimiter()
    const ipRule = { max: 2, windowMs: 10_000 }
    const deviceRule = { max: 1, windowMs: 10_000 }
    const t0 = 1_000_000

    expect(limiter.check('games:ip', '127.0.0.1', ipRule, t0)).toEqual({
      allowed: true,
      retryAfterSec: 0,
    })
    expect(limiter.check('games:ip', '127.0.0.1', ipRule, t0 + 1000)).toEqual({
      allowed: true,
      retryAfterSec: 0,
    })
    expect(limiter.check('games:ip', '127.0.0.1', ipRule, t0 + 2500)).toEqual({
      allowed: false,
      retryAfterSec: 8,
    })

    expect(limiter.check('games:ip', '10.0.0.2', ipRule, t0 + 2500)).toEqual({
      allowed: true,
      retryAfterSec: 0,
    })

    expect(limiter.check('games:device', 'device-1', deviceRule, t0)).toEqual({
      allowed: true,
      retryAfterSec: 0,
    })
    expect(() => limiter.assertAllowed('games:device', 'device-1', deviceRule, t0 + 100)).toThrow(
      RateLimitError,
    )

    try {
      limiter.assertAllowed('games:device', 'device-1', deviceRule, t0 + 100)
      expect.unreachable('Expected RateLimitError')
    } catch (err) {
      expect(err).toBeInstanceOf(AppError)
      const rateErr = err as RateLimitError
      expect(rateErr.statusCode).toBe(429)
      expect(rateErr.code).toBe('RATE_LIMITED')
      expect(rateErr.retryAfterSec).toBe(10)
    }
  })

  it('resets the window once windowMs elapses', () => {
    const limiter = new RateLimiter()
    const rule = { max: 2, windowMs: 5_000 }
    const t0 = 2_000_000

    expect(limiter.check('uploads:device', 'dev-a', rule, t0).allowed).toBe(true)
    expect(limiter.check('uploads:device', 'dev-a', rule, t0 + 100).allowed).toBe(true)
    expect(limiter.check('uploads:device', 'dev-a', rule, t0 + 4_999).allowed).toBe(false)

    expect(limiter.check('uploads:device', 'dev-a', rule, t0 + 5_000)).toEqual({
      allowed: true,
      retryAfterSec: 0,
    })
  })

  it('isolates scopes sharing the same key and prunes expired buckets lazily', () => {
    const limiter = new RateLimiter({ pruneIntervalMs: 10_000 })
    const rule = { max: 1, windowMs: 5_000 }
    const t0 = 3_000_000

    expect(limiter.check('games:ip', '192.168.1.1', rule, t0).allowed).toBe(true)
    expect(limiter.check('uploads:ip', '192.168.1.1', rule, t0).allowed).toBe(true)
    expect(limiter.check('games:ip', '192.168.1.1', rule, t0 + 100).allowed).toBe(false)
    expect(limiter.check('uploads:ip', '192.168.1.1', rule, t0 + 100).allowed).toBe(false)
    expect(limiter.size).toBe(2)

    expect(limiter.check('rescore:ip', '192.168.1.2', rule, t0 + 10_000).allowed).toBe(true)
    expect(limiter.size).toBe(1)
  })

  it('exports default rate limit rules with relaxed per-IP limits and preserved per-device limits', () => {
    const fifteenMinutesMs = 15 * 60 * 1000
    expect(DEFAULT_RATE_LIMITS).toEqual({
      'devices:ip': { max: 200, windowMs: fifteenMinutesMs },
      'games:ip': { max: 300, windowMs: fifteenMinutesMs },
      'games:device': { max: 30, windowMs: fifteenMinutesMs },
      'uploads:ip': { max: 4000, windowMs: fifteenMinutesMs },
      'uploads:device': { max: 120, windowMs: fifteenMinutesMs },
      'rescore:ip': { max: 300, windowMs: fifteenMinutesMs },
      'rescore:device': { max: 30, windowMs: fifteenMinutesMs },
      'shares:ip': { max: 600, windowMs: fifteenMinutesMs },
      'shares:device': { max: 60, windowMs: fifteenMinutesMs },
      'photos:ip': { max: 2000, windowMs: fifteenMinutesMs },
      'photos:device': { max: 120, windowMs: fifteenMinutesMs },
    })
  })
})
