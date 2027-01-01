export type ParsedByteRange =
  | { readonly kind: 'full' }
  | { readonly kind: 'partial'; readonly start: number; readonly end: number }
  | { readonly kind: 'unsatisfiable' }

const BYTE_RANGE_REGEX = /^bytes=(\d*)-(\d*)$/i

export function parseByteRange(header: string | undefined, fileSize: number): ParsedByteRange {
  if (header === undefined) {
    return { kind: 'full' }
  }

  if (!Number.isSafeInteger(fileSize) || fileSize <= 0) {
    return { kind: 'unsatisfiable' }
  }

  const match = BYTE_RANGE_REGEX.exec(header.trim())
  if (!match) {
    return { kind: 'unsatisfiable' }
  }

  const startRaw = match[1] ?? ''
  const endRaw = match[2] ?? ''

  if (startRaw.length === 0 && endRaw.length === 0) {
    return { kind: 'unsatisfiable' }
  }

  if (startRaw.length === 0) {
    const suffixLength = Number(endRaw)
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) {
      return { kind: 'unsatisfiable' }
    }
    return {
      kind: 'partial',
      start: Math.max(0, fileSize - suffixLength),
      end: fileSize - 1,
    }
  }

  const start = Number(startRaw)
  if (!Number.isSafeInteger(start) || start >= fileSize) {
    return { kind: 'unsatisfiable' }
  }

  if (endRaw.length === 0) {
    return {
      kind: 'partial',
      start,
      end: fileSize - 1,
    }
  }

  const requestedEnd = Number(endRaw)
  if (!Number.isSafeInteger(requestedEnd) || start > requestedEnd) {
    return { kind: 'unsatisfiable' }
  }

  return {
    kind: 'partial',
    start,
    end: Math.min(requestedEnd, fileSize - 1),
  }
}
