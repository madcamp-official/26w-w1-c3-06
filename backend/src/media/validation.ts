import { AppError } from '../errors.js'

export const MAX_VIDEO_BYTES = 10 * 1024 * 1024
export const MAX_THUMBNAIL_BYTES = 1 * 1024 * 1024
export const MAX_PHOTO_BYTES = 5 * 1024 * 1024

export type VideoMime = 'video/webm' | 'video/mp4'
export type ThumbnailMime = 'image/jpeg' | 'image/webp'
export type PhotoMime = 'image/jpeg'
export type MediaMime = VideoMime | ThumbnailMime

const WEBM_DOCTYPE = Buffer.from('webm', 'ascii')
const FTYP_MAGIC = Buffer.from('ftyp', 'ascii')
const RIFF_MAGIC = Buffer.from('RIFF', 'ascii')
const WEBP_MAGIC = Buffer.from('WEBP', 'ascii')

const MIME_EXTENSIONS: Record<MediaMime, 'webm' | 'mp4' | 'jpg' | 'webp'> = {
  'video/webm': 'webm',
  'video/mp4': 'mp4',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
}

export function normalizeMime(raw: string | undefined): string | null {
  if (!raw) {
    return null
  }
  const base = raw.split(';', 1)[0]?.trim().toLowerCase() ?? ''
  return base.length > 0 ? base : null
}

export function detectVideoSignature(head: Buffer): VideoMime | null {
  if (
    head.length >= 4 &&
    head[0] === 0x1a &&
    head[1] === 0x45 &&
    head[2] === 0xdf &&
    head[3] === 0xa3 &&
    head.subarray(0, 64).includes(WEBM_DOCTYPE)
  ) {
    return 'video/webm'
  }

  if (head.length >= 12 && head.subarray(4, 8).equals(FTYP_MAGIC)) {
    const boxSize = head.readUInt32BE(0)
    if (boxSize === 0 || boxSize === 1 || boxSize >= 8) {
      return 'video/mp4'
    }
  }

  return null
}

export function detectThumbnailSignature(head: Buffer): ThumbnailMime | null {
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) {
    return 'image/jpeg'
  }

  if (
    head.length >= 12 &&
    head.subarray(0, 4).equals(RIFF_MAGIC) &&
    head.subarray(8, 12).equals(WEBP_MAGIC)
  ) {
    return 'image/webp'
  }

  return null
}

export function validateVideoMedia(declaredMime: string | undefined, head: Buffer): VideoMime {
  const normalized = normalizeMime(declaredMime)
  if (normalized !== 'video/webm' && normalized !== 'video/mp4') {
    throw new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Unsupported video media type')
  }

  const detected = detectVideoSignature(head)
  if (detected !== normalized) {
    throw new AppError(
      415,
      'UNSUPPORTED_MEDIA_TYPE',
      'Video file signature does not match declared media type',
    )
  }

  return normalized
}

export function validateThumbnailMedia(
  declaredMime: string | undefined,
  head: Buffer,
): ThumbnailMime {
  const normalized = normalizeMime(declaredMime)
  if (normalized !== 'image/jpeg' && normalized !== 'image/webp') {
    throw new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Unsupported thumbnail media type')
  }

  const detected = detectThumbnailSignature(head)
  if (detected !== normalized) {
    throw new AppError(
      415,
      'UNSUPPORTED_MEDIA_TYPE',
      'Thumbnail file signature does not match declared media type',
    )
  }

  return normalized
}

export function validatePhotoMedia(
  declaredMime: string | undefined,
  head: Buffer,
): PhotoMime {
  const normalized = normalizeMime(declaredMime)
  if (normalized !== 'image/jpeg') {
    throw new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Unsupported photo media type')
  }

  const detected = detectThumbnailSignature(head)
  if (detected !== 'image/jpeg') {
    throw new AppError(
      415,
      'UNSUPPORTED_MEDIA_TYPE',
      'Photo file signature does not match declared media type',
    )
  }

  return normalized
}

export function extensionForMime(mime: MediaMime): 'webm' | 'mp4' | 'jpg' | 'webp' {
  return MIME_EXTENSIONS[mime]
}
