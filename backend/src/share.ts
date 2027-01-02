import { randomBytes } from 'node:crypto'

export const SHARE_TOKEN_REGEX = /^[A-Za-z0-9_-]{43}$/
export const MAX_SHARED_PHOTOS_PER_GAME = 20

export function generateShareToken(): string {
  return randomBytes(32).toString('base64url')
}

export function isValidShareToken(value: unknown): value is string {
  return typeof value === 'string' && SHARE_TOKEN_REGEX.test(value)
}

export function sharedPerformanceVideoUrl(token: string, performanceId: string): string {
  return `/api/shared/games/${token}/performances/${performanceId}/video`
}

export function redactShareTokenFromUrl(url: string): string {
  return url.replace(
    /(\/+(?:api\/shared\/(?:games|photos)|game|photo)\/)([^/?#]+)/g,
    '$1[REDACTED]',
  )
}
