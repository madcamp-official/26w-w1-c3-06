import { createHmac, timingSafeEqual } from 'node:crypto'

export type MediaKind = 'video' | 'thumbnail'

export const MEDIA_URL_TTL_SECONDS = 600

const EXP_REGEX = /^\d+$/

export interface SignMediaUrlParams {
  readonly kind: MediaKind
  readonly performanceId: string
  readonly secret: string
  readonly nowMs?: number
  readonly ttlSeconds?: number
}

export interface SignedMediaUrl {
  readonly url: string
  readonly expiresAt: string
}

export interface VerifyMediaSignatureParams {
  readonly kind: MediaKind
  readonly performanceId: string
  readonly exp: string | undefined
  readonly sig: string | undefined
  readonly secret: string
  readonly nowMs?: number
}

export type VerifyMediaSignatureResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: 'invalid' | 'expired' }

function computeMediaSignature(
  kind: MediaKind,
  performanceId: string,
  exp: number,
  secret: string,
): string {
  return createHmac('sha256', secret)
    .update(`${kind}:${performanceId}:${exp}`, 'utf8')
    .digest('base64url')
}

export function signMediaUrl(params: SignMediaUrlParams): SignedMediaUrl {
  const nowMs = params.nowMs ?? Date.now()
  const ttlSeconds = params.ttlSeconds ?? MEDIA_URL_TTL_SECONDS
  const exp = Math.floor(nowMs / 1000) + ttlSeconds
  const sig = computeMediaSignature(params.kind, params.performanceId, exp, params.secret)

  return {
    url: `/api/media/performances/${params.performanceId}/${params.kind}?exp=${exp}&sig=${sig}`,
    expiresAt: new Date(exp * 1000).toISOString(),
  }
}

export function verifyMediaSignature(
  params: VerifyMediaSignatureParams,
): VerifyMediaSignatureResult {
  if (!params.exp || !params.sig || !EXP_REGEX.test(params.exp)) {
    return { ok: false, reason: 'invalid' }
  }

  const expSec = Number(params.exp)
  if (!Number.isSafeInteger(expSec)) {
    return { ok: false, reason: 'invalid' }
  }

  const expected = computeMediaSignature(params.kind, params.performanceId, expSec, params.secret)
  const providedBuf = Buffer.from(params.sig, 'utf8')
  const expectedBuf = Buffer.from(expected, 'utf8')
  if (providedBuf.length !== expectedBuf.length || !timingSafeEqual(providedBuf, expectedBuf)) {
    return { ok: false, reason: 'invalid' }
  }

  const nowSec = Math.floor((params.nowMs ?? Date.now()) / 1000)
  if (nowSec > expSec) {
    return { ok: false, reason: 'expired' }
  }

  return { ok: true }
}

export function redactMediaSignatureFromUrl(url: string): string {
  return url.replace(/(^|[?&])sig=[^&]+/g, '$1sig=[REDACTED]')
}
