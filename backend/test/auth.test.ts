import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  authenticateDevice,
  generateDeviceToken,
  hashDeviceToken,
  parseBearerToken,
} from '../src/auth.js'
import { AppError } from '../src/errors.js'
import { createTestDatabase, type TestDatabase } from './helpers/pg.js'

describe('device auth', () => {
  let db: TestDatabase

  beforeAll(async () => {
    db = await createTestDatabase()
  })

  afterAll(async () => {
    await db.close()
  })

  it('generates base64url tokens and deterministic 64-char SHA-256 hex hashes', () => {
    const tokenA = generateDeviceToken()
    const tokenB = generateDeviceToken()

    expect(tokenA).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(tokenB).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(tokenA).not.toBe(tokenB)

    const hashA1 = hashDeviceToken(tokenA)
    const hashA2 = hashDeviceToken(tokenA)
    expect(hashA1).toMatch(/^[0-9a-f]{64}$/)
    expect(hashA1).toBe(hashA2)
    expect(hashA1).not.toBe(hashDeviceToken(tokenB))
  })

  it('parses strict Bearer authorization headers', () => {
    expect(parseBearerToken('Bearer abc_123-XYZ')).toBe('abc_123-XYZ')
    expect(parseBearerToken('bearer token-val')).toBe('token-val')
    expect(parseBearerToken('BEARER token-val')).toBe('token-val')

    expect(parseBearerToken(undefined)).toBeNull()
    expect(parseBearerToken('')).toBeNull()
    expect(parseBearerToken('Bearer ')).toBeNull()
    expect(parseBearerToken('Bearer  double-space')).toBeNull()
    expect(parseBearerToken(' Bearer leading-space')).toBeNull()
    expect(parseBearerToken('Bearer trailing-space ')).toBeNull()
    expect(parseBearerToken('Bearer two tokens')).toBeNull()
    expect(parseBearerToken('Basic abc123')).toBeNull()
  })

  it('authenticates a registered device and rejects unknown or malformed tokens without leaking them', async () => {
    const token = generateDeviceToken()
    const tokenHash = hashDeviceToken(token)
    const inserted = await db.pool.query<{ id: string }>(
      'INSERT INTO devices (token_hash) VALUES ($1) RETURNING id',
      [tokenHash],
    )
    const deviceId = inserted.rows[0]?.id
    expect(deviceId).toBeDefined()

    const authed = await authenticateDevice(db.pool, `Bearer ${token}`)
    expect(authed).toEqual({ deviceId })

    await expect(authenticateDevice(db.pool, undefined)).rejects.toMatchObject({
      statusCode: 401,
      code: 'UNAUTHORIZED',
    })

    const unknownToken = generateDeviceToken()
    try {
      await authenticateDevice(db.pool, `Bearer ${unknownToken}`)
      expect.unreachable('Expected authenticateDevice to reject unknown token')
    } catch (err) {
      expect(err).toBeInstanceOf(AppError)
      const appErr = err as AppError
      expect(appErr.statusCode).toBe(401)
      expect(appErr.code).toBe('UNAUTHORIZED')
      expect(appErr.message).not.toContain(unknownToken)
    }
  })
})
