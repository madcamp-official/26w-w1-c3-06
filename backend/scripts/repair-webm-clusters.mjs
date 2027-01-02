#!/usr/bin/env node
/**
 * Repairs WebM files corrupted by @fix-webm-duration/fix, where the first
 * Cluster was written with a finite EBML size up to EOF, nesting subsequent
 * unknown-size Clusters inside it.
 *
 * Usage:
 *   node repair-webm-clusters.mjs [--apply] <file-or-dir> [...]
 *
 * Dry-run by default: prints target files without modifying them.
 * Pass --apply to patch files in place via atomic temp-file + rename while
 * preserving file owner (uid/gid) and permissions (mode).
 */
import { randomBytes } from 'node:crypto'
import { chmod, chown, lstat, open, readdir, readFile, realpath, rename, unlink } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const EBML_ID = 0x1a45dfa3
const DOCTYPE_ID = 0x4282
const SEGMENT_ID = 0x18538067
const CLUSTER_ID = 0x1f43b675
const VOID_ID = 0xec
const CRC32_ID = 0xbf

// Matroska/WebM level-1 Segment child element IDs that terminate an unknown-size Cluster.
const SEGMENT_CHILD_IDS = new Set([
  0x114d9b74, // SeekHead
  0x1549a966, // Info
  0x1654ae6b, // Tracks
  0x1043a770, // Chapters
  CLUSTER_ID, // Cluster
  0x1c53bb6b, // Cues
  0x1941a469, // Attachments
  0x1254c367, // Tags
])

// Valid Cluster child element IDs per Matroska/WebM specification (+ global Void / CRC-32).
const CLUSTER_CHILD_IDS = new Set([
  0xe7, // Timestamp
  0x5854, // SilentTracks
  0xa7, // Position
  0xab, // PrevSize
  0xa3, // SimpleBlock
  0xa0, // BlockGroup
  0xaf, // EncryptedBlock
  VOID_ID,
  CRC32_ID,
])

/**
 * Reads an EBML Element ID (1..4 bytes) keeping its VINT marker bit intact.
 */
function readElementId(buf, offset, end) {
  if (offset >= end) return null
  const first = buf[offset]
  if (first === 0) return null

  let mask = 0x80
  let length = 1
  while ((first & mask) === 0 && length < 4) {
    mask >>= 1
    length += 1
  }
  if ((first & mask) === 0 || offset + length > end) return null

  let value = first
  let dataBits = first & (mask - 1)
  let allOnes = dataBits === mask - 1
  for (let i = 1; i < length; i += 1) {
    const byte = buf[offset + i]
    value = value * 256 + byte
    dataBits = dataBits * 256 + byte
    if (byte !== 0xff) allOnes = false
  }

  // RFC 8794: Element ID VINT_DATA cannot be all 0s or all 1s.
  if (dataBits === 0 || allOnes) return null
  return { id: value, length }
}

/**
 * Reads an EBML Element Data Size VINT (1..8 bytes) using BigInt to avoid
 * 32-bit overflow.
 */
function readElementSize(buf, offset, end) {
  if (offset >= end) return null
  const first = buf[offset]
  if (first === 0) return null

  let mask = 0x80
  let length = 1
  while ((first & mask) === 0 && length < 8) {
    mask >>= 1
    length += 1
  }
  if ((first & mask) === 0 || offset + length > end) return null

  const firstData = first & (mask - 1)
  let value = BigInt(firstData)
  let allOnes = firstData === mask - 1
  for (let i = 1; i < length; i += 1) {
    const byte = buf[offset + i]
    value = (value << 8n) | BigInt(byte)
    if (byte !== 0xff) allOnes = false
  }

  return {
    value,
    length,
    unknown: allOnes,
    offset,
  }
}

/**
 * Returns the EBML "unknown size" VINT of the exact given byte width (1..8).
 * Examples: width=1 -> FF, width=2 -> 7F FF, width=3 -> 3F FF FF, width=8 -> 01 FF..FF.
 */
export function encodeUnknownVintSize(width) {
  if (!Number.isInteger(width) || width < 1 || width > 8) {
    throw new RangeError(`Invalid EBML VINT width: ${width}`)
  }
  const out = Buffer.alloc(width, 0xff)
  out[0] = (1 << (9 - width)) - 1
  return out
}

function parseEbmlHeaderDocType(buf, start, end) {
  let pos = start
  let docType = null
  while (pos < end) {
    const id = readElementId(buf, pos, end)
    if (!id) return null
    const size = readElementSize(buf, pos + id.length, end)
    if (!size || size.unknown) return null
    const dataStart = pos + id.length + size.length
    const dataEnd = dataStart + Number(size.value)
    if (dataEnd > end) return null
    if (id.id === DOCTYPE_ID) {
      docType = buf.subarray(dataStart, dataEnd).toString('ascii').replace(/\0+$/, '')
    }
    pos = dataEnd
  }
  return docType
}

/**
 * Verifies that an element inside the first Cluster looks like a real nested
 * Cluster by checking its child EBML structure (at least one valid Cluster
 * child element with a valid finite size within bounds).
 */
function advanceNestedCluster(buf, clusterDataStart, clusterLimit) {
  let pos = clusterDataStart
  let validChildCount = 0
  while (pos < clusterLimit) {
    const childId = readElementId(buf, pos, clusterLimit)
    if (!childId) return null
    if (SEGMENT_CHILD_IDS.has(childId.id)) {
      break
    }
    if (!CLUSTER_CHILD_IDS.has(childId.id)) return null
    const childSize = readElementSize(buf, pos + childId.length, clusterLimit)
    if (!childSize || childSize.unknown) return null
    const childEnd = pos + childId.length + childSize.length + Number(childSize.value)
    if (childEnd > clusterLimit) return null
    validChildCount += 1
    pos = childEnd
  }
  if (validChildCount === 0) return null
  return pos
}

/**
 * Parses a WebM buffer's EBML structure and determines whether its first
 * Cluster has a finite size containing at least one nested Cluster element.
 */
export function inspectWebmForNestedCluster(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 16) {
    return { needsRepair: false, reason: 'not-webm' }
  }

  // 1. Parse EBML Header at offset 0.
  const headerId = readElementId(buf, 0, buf.length)
  if (!headerId || headerId.id !== EBML_ID) {
    return { needsRepair: false, reason: 'not-webm' }
  }
  const headerSize = readElementSize(buf, headerId.length, buf.length)
  if (!headerSize || headerSize.unknown) {
    return { needsRepair: false, reason: 'invalid-ebml-header' }
  }
  const headerStart = headerId.length + headerSize.length
  const headerEnd = headerStart + Number(headerSize.value)
  if (headerEnd > buf.length) {
    return { needsRepair: false, reason: 'truncated-ebml-header' }
  }
  const docType = parseEbmlHeaderDocType(buf, headerStart, headerEnd)
  if (docType !== 'webm') {
    return { needsRepair: false, reason: 'not-webm' }
  }

  // 2. Locate Segment element at top level.
  let topPos = headerEnd
  let segmentStart = -1
  let segmentEnd = -1
  while (topPos < buf.length) {
    const id = readElementId(buf, topPos, buf.length)
    if (!id) return { needsRepair: false, reason: 'invalid-top-level' }
    const size = readElementSize(buf, topPos + id.length, buf.length)
    if (!size) return { needsRepair: false, reason: 'invalid-top-level' }
    const dataStart = topPos + id.length + size.length
    if (id.id === SEGMENT_ID) {
      segmentStart = dataStart
      if (size.unknown) {
        segmentEnd = buf.length
      } else {
        const end = dataStart + Number(size.value)
        if (end > buf.length) return { needsRepair: false, reason: 'truncated-segment' }
        segmentEnd = end
      }
      break
    }
    if (size.unknown) return { needsRepair: false, reason: 'invalid-top-level' }
    const nextPos = dataStart + Number(size.value)
    if (nextPos > buf.length) return { needsRepair: false, reason: 'truncated-top-level' }
    topPos = nextPos
  }

  if (segmentStart < 0) {
    return { needsRepair: false, reason: 'no-segment' }
  }

  // 3. Walk Segment children until the first Cluster.
  let segPos = segmentStart
  while (segPos < segmentEnd) {
    const childId = readElementId(buf, segPos, segmentEnd)
    if (!childId) return { needsRepair: false, reason: 'invalid-segment-child' }
    const childSize = readElementSize(buf, segPos + childId.length, segmentEnd)
    if (!childSize) return { needsRepair: false, reason: 'invalid-segment-child' }
    const childDataStart = segPos + childId.length + childSize.length

    if (childId.id === CLUSTER_ID) {
      if (childSize.unknown) {
        return { needsRepair: false, reason: 'first-cluster-unknown-size' }
      }
      const clusterEnd = childDataStart + Number(childSize.value)
      if (clusterEnd > segmentEnd) {
        return { needsRepair: false, reason: 'truncated-first-cluster' }
      }

      // 4. Parse EBML children inside the finite first Cluster to check for nested Clusters.
      let pos = childDataStart
      let nestedClusterCount = 0
      let firstNestedClusterOffset = null
      while (pos < clusterEnd) {
        const innerId = readElementId(buf, pos, clusterEnd)
        if (!innerId) {
          return { needsRepair: false, reason: 'unparseable-cluster-child' }
        }
        const innerSize = readElementSize(buf, pos + innerId.length, clusterEnd)
        if (!innerSize) {
          return { needsRepair: false, reason: 'unparseable-cluster-child' }
        }
        const innerDataStart = pos + innerId.length + innerSize.length

        if (innerId.id === CLUSTER_ID) {
          let nestedEnd
          if (innerSize.unknown) {
            nestedEnd = advanceNestedCluster(buf, innerDataStart, clusterEnd)
            if (nestedEnd === null) {
              return { needsRepair: false, reason: 'invalid-nested-cluster' }
            }
          } else {
            const declaredEnd = innerDataStart + Number(innerSize.value)
            if (declaredEnd > clusterEnd) {
              return { needsRepair: false, reason: 'truncated-nested-cluster' }
            }
            const verifiedEnd = advanceNestedCluster(buf, innerDataStart, declaredEnd)
            if (verifiedEnd !== declaredEnd) {
              return { needsRepair: false, reason: 'invalid-nested-cluster' }
            }
            nestedEnd = declaredEnd
          }
          nestedClusterCount += 1
          if (firstNestedClusterOffset === null) {
            firstNestedClusterOffset = pos
          }
          pos = nestedEnd
          continue
        }

        if (innerSize.unknown) {
          return { needsRepair: false, reason: 'unexpected-unknown-child' }
        }
        const innerEnd = innerDataStart + Number(innerSize.value)
        if (innerEnd > clusterEnd) {
          return { needsRepair: false, reason: 'truncated-cluster-child' }
        }
        pos = innerEnd
      }

      if (nestedClusterCount === 0) {
        return { needsRepair: false, reason: 'no-nested-cluster' }
      }

      const originalSizeBytes = Buffer.from(
        buf.subarray(childSize.offset, childSize.offset + childSize.length),
      )
      const replacementSizeBytes = encodeUnknownVintSize(childSize.length)
      return {
        needsRepair: true,
        reason: 'nested-cluster-in-first-cluster',
        firstClusterOffset: segPos,
        sizeFieldOffset: childSize.offset,
        sizeFieldLength: childSize.length,
        originalSizeValue: childSize.value,
        originalSizeBytes,
        replacementSizeBytes,
        nestedClusterCount,
        firstNestedClusterOffset,
      }
    }

    if (childSize.unknown) {
      return { needsRepair: false, reason: 'unknown-non-cluster-element' }
    }
    const nextSegPos = childDataStart + Number(childSize.value)
    if (nextSegPos > segmentEnd) {
      return { needsRepair: false, reason: 'truncated-segment-child' }
    }
    segPos = nextSegPos
  }

  return { needsRepair: false, reason: 'no-cluster' }
}

/**
 * Returns a repaired copy of a WebM buffer (or null if no repair is needed).
 * Only the first Cluster's size VINT bytes are replaced with the same-width
 * unknown-size VINT; file length and all other bytes remain identical.
 */
export function repairWebmBuffer(buf) {
  const inspection = inspectWebmForNestedCluster(buf)
  if (!inspection.needsRepair) {
    return { repaired: false, buffer: null, inspection }
  }
  const copy = Buffer.from(buf)
  inspection.replacementSizeBytes.copy(copy, inspection.sizeFieldOffset)
  return { repaired: true, buffer: copy, inspection }
}

async function writeFullBuffer(handle, buffer) {
  let offset = 0
  while (offset < buffer.length) {
    const { bytesWritten } = await handle.write(buffer, offset, buffer.length - offset)
    if (bytesWritten <= 0) {
      throw new Error('Failed to write repaired WebM bytes')
    }
    offset += bytesWritten
  }
}

/**
 * Inspects and optionally repairs a single WebM file in place via temp file +
 * atomic rename, preserving uid, gid, and mode.
 */
export async function repairWebmFile(filePath, { apply = false } = {}) {
  const st = await lstat(filePath)
  if (!st.isFile()) {
    return { filePath, status: 'skipped', reason: 'not-regular-file' }
  }

  const original = await readFile(filePath)
  const { repaired, buffer, inspection } = repairWebmBuffer(original)
  if (!repaired || !buffer) {
    return { filePath, status: 'skipped', reason: inspection.reason }
  }

  if (!apply) {
    return { filePath, status: 'would-repair', inspection }
  }

  const dir = path.dirname(filePath)
  const base = path.basename(filePath)
  const tempPath = path.join(dir, `.${base}.repair-${process.pid}-${randomBytes(6).toString('hex')}.tmp`)
  const mode = st.mode & 0o7777

  let handle = null
  try {
    handle = await open(tempPath, 'wx', mode)
    await writeFullBuffer(handle, buffer)
    await handle.sync()
    await handle.close()
    handle = null

    await chmod(tempPath, mode)
    try {
      await chown(tempPath, st.uid, st.gid)
    } catch (err) {
      const tempStat = await lstat(tempPath)
      if (tempStat.uid !== st.uid || tempStat.gid !== st.gid) {
        throw err
      }
    }

    await rename(tempPath, filePath)
    return { filePath, status: 'repaired', inspection }
  } catch (err) {
    if (handle) {
      await handle.close().catch(() => undefined)
    }
    await unlink(tempPath).catch(() => undefined)
    throw err
  }
}

async function collectTargets(inputPaths) {
  const files = []
  async function walk(targetPath, explicit) {
    const st = await lstat(targetPath)
    if (st.isSymbolicLink()) return
    if (st.isFile()) {
      if (explicit || targetPath.toLowerCase().endsWith('.webm')) {
        files.push(targetPath)
      }
      return
    }
    if (st.isDirectory()) {
      const entries = await readdir(targetPath, { withFileTypes: true })
      entries.sort((a, b) => a.name.localeCompare(b.name))
      for (const entry of entries) {
        await walk(path.join(targetPath, entry.name), false)
      }
    }
  }
  for (const inputPath of inputPaths) {
    await walk(inputPath, true)
  }
  return files
}

export async function scanAndRepair(inputPaths, { apply = false } = {}) {
  const targets = await collectTargets(inputPaths)
  const results = []
  for (const filePath of targets) {
    results.push(await repairWebmFile(filePath, { apply }))
  }
  return results
}

export function parseCliArgs(argv) {
  let apply = false
  let help = false
  const paths = []

  for (const arg of argv) {
    if (arg === '--apply') {
      apply = true
    } else if (arg === '--help' || arg === '-h') {
      help = true
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`)
    } else {
      paths.push(arg)
    }
  }

  return { apply, help, paths }
}

function formatHex(buf) {
  return Array.from(buf, byte => byte.toString(16).toUpperCase().padStart(2, '0')).join(' ')
}

function printUsage(stream) {
  stream.write(
    'Usage: node repair-webm-clusters.mjs [--apply] <file-or-dir> [...]\n'
      + '  Dry-run by default: lists WebM files whose first Cluster nests subsequent Clusters.\n'
      + '  --apply  Patch matching files in place using temp file + rename.\n',
  )
}

async function runCli() {
  let parsed
  try {
    parsed = parseCliArgs(process.argv.slice(2))
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`)
    printUsage(process.stderr)
    process.exitCode = 1
    return
  }

  if (parsed.help) {
    printUsage(process.stdout)
    return
  }

  if (parsed.paths.length === 0) {
    process.stderr.write('At least one file or directory path is required.\n')
    printUsage(process.stderr)
    process.exitCode = 1
    return
  }

  const results = await scanAndRepair(parsed.paths, { apply: parsed.apply })
  let matched = 0
  let skipped = 0

  for (const result of results) {
    if (result.status === 'would-repair' || result.status === 'repaired') {
      matched += 1
      const { inspection } = result
      const action = result.status === 'repaired' ? 'REPAIRED' : 'WOULD REPAIR'
      process.stdout.write(
        `${action} ${result.filePath} `
          + `(offset=${inspection.sizeFieldOffset}, `
          + `${formatHex(inspection.originalSizeBytes)} -> ${formatHex(inspection.replacementSizeBytes)}, `
          + `nestedClusters=${inspection.nestedClusterCount})\n`,
      )
    } else {
      skipped += 1
    }
  }

  const modeLabel = parsed.apply ? 'apply' : 'dry-run'
  process.stdout.write(
    `Summary (${modeLabel}): scanned=${results.length}, ${parsed.apply ? 'repaired' : 'targets'}=${matched}, skipped=${skipped}\n`,
  )
}

async function isDirectEntry() {
  if (!process.argv[1]) return false
  try {
    const [selfPath, entryPath] = await Promise.all([
      realpath(fileURLToPath(import.meta.url)),
      realpath(process.argv[1]),
    ])
    return selfPath === entryPath
  } catch {
    return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
  }
}

if (await isDirectEntry()) {
  await runCli()
}
