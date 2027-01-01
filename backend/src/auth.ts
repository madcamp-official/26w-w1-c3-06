import { createHash, randomBytes } from 'node:crypto'
import type { Pool } from 'pg'
import { AppError } from './errors.js'

const BEARER_HEADER_REGEX = /^bearer ([^\s]+)$/i

export function generateDeviceToken(): string {
  return randomBytes(32).toString('base64url')
}

export function hashDeviceToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex')
}

export function parseBearerToken(header: string | undefined): string | null {
  if (!header) {
    return null
  }
  const match = BEARER_HEADER_REGEX.exec(header)
  return match?.[1] ?? null
}

export async function authenticateDevice(
  pool: Pool,
  header: string | undefined,
): Promise<{ deviceId: string }> {
  const token = parseBearerToken(header)
  if (!token) {
    throw new AppError(401, 'UNAUTHORIZED', 'Missing or invalid authorization header')
  }

  const tokenHash = hashDeviceToken(token)
  const result = await pool.query<{ id: string }>(
    'SELECT id FROM devices WHERE token_hash = $1',
    [tokenHash],
  )
  const device = result.rows[0]
  if (!device) {
    throw new AppError(401, 'UNAUTHORIZED', 'Invalid device token')
  }

  return { deviceId: device.id }
}
