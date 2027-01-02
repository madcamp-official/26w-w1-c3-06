import { execFile } from 'node:child_process'
import { chmod, lstat, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'

interface RepairInspection {
  needsRepair: boolean
  reason: string
  firstClusterOffset?: number
  sizeFieldOffset?: number
  sizeFieldLength?: number
  originalSizeValue?: bigint
  originalSizeBytes?: Buffer
  replacementSizeBytes?: Buffer
  nestedClusterCount?: number
  firstNestedClusterOffset?: number
}

interface RepairFileResult {
  filePath: string
  status: 'skipped' | 'would-repair' | 'repaired'
  reason?: string
  inspection?: RepairInspection
}

interface RepairScriptModule {
  encodeUnknownVintSize: (width: number) => Buffer
  inspectWebmForNestedCluster: (buf: Buffer) => RepairInspection
  repairWebmBuffer: (buf: Buffer) => {
    repaired: boolean
    buffer: Buffer | null
    inspection: RepairInspection
  }
  repairWebmFile: (filePath: string, options?: { apply?: boolean }) => Promise<RepairFileResult>
  scanAndRepair: (inputPaths: string[], options?: { apply?: boolean }) => Promise<RepairFileResult[]>
}

const execFileAsync = promisify(execFile)
const scriptPath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../scripts/repair-webm-clusters.mjs',
)
const {
  encodeUnknownVintSize,
  inspectWebmForNestedCluster,
  repairWebmBuffer,
  repairWebmFile,
  scanAndRepair,
} = (await import(pathToFileURL(scriptPath).href)) as RepairScriptModule

const EBML_ID = 0x1a45dfa3
const SEGMENT_ID = 0x18538067
const INFO_ID = 0x1549a966
const TRACKS_ID = 0x1654ae6b
const CLUSTER_ID = 0x1f43b675
const UNKNOWN_SIZE_8 = Buffer.from([0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff])

function encodeId(id: number): Buffer {
  const bytes: number[] = []
  let value = id
  while (value > 0) {
    bytes.unshift(value & 0xff)
    value = Math.floor(value / 256)
  }
  return Buffer.from(bytes)
}

function encodeVintSize(size: number, minWidth = 1): Buffer {
  let width = minWidth
  while (width < 8 && size >= 2 ** (7 * width) - 1) width += 1
  const out = Buffer.alloc(width)
  let value = size
  for (let i = width - 1; i >= 0; i -= 1) {
    out[i] = value & 0xff
    value = Math.floor(value / 256)
  }
  out[0] = (out[0] ?? 0) | (1 << (8 - width))
  return out
}

function ebml(id: number, body: Buffer, options: { unknown?: boolean; minSizeWidth?: number } = {}): Buffer {
  const sizeBuf = options.unknown
    ? UNKNOWN_SIZE_8
    : encodeVintSize(body.length, options.minSizeWidth ?? 1)
  return Buffer.concat([encodeId(id), sizeBuf, body])
}

function uintBuf(value: number): Buffer {
  if (value === 0) return Buffer.from([0])
  const bytes: number[] = []
  let v = value
  while (v > 0) {
    bytes.unshift(v & 0xff)
    v = Math.floor(v / 256)
  }
  return Buffer.from(bytes)
}

function simpleBlock(track: number, relTimeMs: number, payload: Buffer): Buffer {
  const hdr = Buffer.alloc(4)
  hdr.writeUInt8(0x80 | track, 0)
  hdr.writeInt16BE(relTimeMs, 1)
  hdr.writeUInt8(0x80, 3)
  return ebml(0xa3, Buffer.concat([hdr, payload]))
}

function buildHeaderAndPrefix(docType = 'webm'): { header: Buffer; prefix: Buffer } {
  const header = ebml(
    EBML_ID,
    Buffer.concat([
      ebml(0x4286, uintBuf(1)),
      ebml(0x42f7, uintBuf(1)),
      ebml(0x42f2, uintBuf(4)),
      ebml(0x42f3, uintBuf(8)),
      ebml(0x4282, Buffer.from(docType, 'ascii')),
      ebml(0x4287, uintBuf(4)),
      ebml(0x4285, uintBuf(2)),
    ]),
  )
  const info = ebml(INFO_ID, ebml(0x2ad7b1, uintBuf(1_000_000)))
  const tracks = ebml(TRACKS_ID, ebml(0xae, ebml(0xd7, uintBuf(1))))
  return { header, prefix: Buffer.concat([info, tracks]) }
}

function buildCorruptedWebm(options: { sizeWidth?: number; payloadSize?: number } = {}): {
  buffer: Buffer
  sizeFieldOffset: number
  sizeFieldLength: number
} {
  const { header, prefix } = buildHeaderAndPrefix('webm')
  const filler = Buffer.alloc(options.payloadSize ?? 20_000, 0x42)

  const cluster1OwnBody = Buffer.concat([
    ebml(0xe7, uintBuf(0)),
    simpleBlock(1, 0, filler),
  ])
  const cluster2 = ebml(
    CLUSTER_ID,
    Buffer.concat([ebml(0xe7, uintBuf(1000)), simpleBlock(1, 0, Buffer.from([1, 2, 3, 4]))]),
    { unknown: true },
  )
  const cluster3 = ebml(
    CLUSTER_ID,
    Buffer.concat([ebml(0xe7, uintBuf(2000)), simpleBlock(1, 0, Buffer.from([5, 6, 7, 8]))]),
    { unknown: true },
  )

  const nestedBody = Buffer.concat([cluster1OwnBody, cluster2, cluster3])
  const sizeBuf = encodeVintSize(nestedBody.length, options.sizeWidth ?? 1)
  const cluster1Corrupted = Buffer.concat([encodeId(CLUSTER_ID), sizeBuf, nestedBody])

  const segmentPrefix = Buffer.concat([encodeId(SEGMENT_ID), UNKNOWN_SIZE_8, prefix])
  const sizeFieldOffset = header.length + segmentPrefix.length + 4
  const buffer = Buffer.concat([header, segmentPrefix, cluster1Corrupted])

  return { buffer, sizeFieldOffset, sizeFieldLength: sizeBuf.length }
}

function buildValidFiniteWebm(payloadInsideBlock?: Buffer): Buffer {
  const { header, prefix } = buildHeaderAndPrefix('webm')
  const cluster1 = ebml(
    CLUSTER_ID,
    Buffer.concat([
      ebml(0xe7, uintBuf(0)),
      simpleBlock(1, 0, payloadInsideBlock ?? Buffer.from([0x10, 0x20, 0x30])),
    ]),
  )
  const cluster2 = ebml(
    CLUSTER_ID,
    Buffer.concat([
      ebml(0xe7, uintBuf(1000)),
      simpleBlock(1, 0, Buffer.from([0x40, 0x50, 0x60])),
    ]),
  )
  return Buffer.concat([header, ebml(SEGMENT_ID, Buffer.concat([prefix, cluster1, cluster2]))])
}

function buildOriginalMediaRecorderWebm(): Buffer {
  const { header, prefix } = buildHeaderAndPrefix('webm')
  const cluster1 = ebml(
    CLUSTER_ID,
    Buffer.concat([ebml(0xe7, uintBuf(0)), simpleBlock(1, 0, Buffer.from([0xaa, 0xbb]))]),
    { unknown: true },
  )
  const cluster2 = ebml(
    CLUSTER_ID,
    Buffer.concat([ebml(0xe7, uintBuf(1000)), simpleBlock(1, 0, Buffer.from([0xcc, 0xdd]))]),
    { unknown: true },
  )
  return Buffer.concat([
    header,
    ebml(SEGMENT_ID, Buffer.concat([prefix, cluster1, cluster2]), { unknown: true }),
  ])
}

const tempDirs: string[] = []

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) await rm(dir, { recursive: true, force: true })
  }
})

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'repair-webm-test-'))
  tempDirs.push(dir)
  return dir
}

describe('repair-webm-clusters', () => {
  it('encodes EBML unknown-size VINTs for all widths 1..8', () => {
    expect(encodeUnknownVintSize(1)).toEqual(Buffer.from([0xff]))
    expect(encodeUnknownVintSize(2)).toEqual(Buffer.from([0x7f, 0xff]))
    expect(encodeUnknownVintSize(3)).toEqual(Buffer.from([0x3f, 0xff, 0xff]))
    expect(encodeUnknownVintSize(4)).toEqual(Buffer.from([0x1f, 0xff, 0xff, 0xff]))
    expect(encodeUnknownVintSize(5)).toEqual(Buffer.from([0x0f, 0xff, 0xff, 0xff, 0xff]))
    expect(encodeUnknownVintSize(6)).toEqual(Buffer.from([0x07, 0xff, 0xff, 0xff, 0xff, 0xff]))
    expect(encodeUnknownVintSize(7)).toEqual(Buffer.from([0x03, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]))
    expect(encodeUnknownVintSize(8)).toEqual(Buffer.from([0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]))
  })

  it('repairs only the first Cluster size field without changing file length or any other byte', () => {
    for (const [payloadSize, expectedWidth, expectedReplacement] of [
      [500, 2, Buffer.from([0x7f, 0xff])],
      [20_000, 3, Buffer.from([0x3f, 0xff, 0xff])],
      [20_000, 4, Buffer.from([0x1f, 0xff, 0xff, 0xff])],
    ] as const) {
      const { buffer, sizeFieldOffset, sizeFieldLength } = buildCorruptedWebm({
        payloadSize,
        sizeWidth: expectedWidth,
      })
      expect(sizeFieldLength).toBe(expectedWidth)

      const { repaired, buffer: fixed, inspection } = repairWebmBuffer(buffer)
      expect(repaired).toBe(true)
      expect(fixed).not.toBeNull()
      expect(inspection.needsRepair).toBe(true)
      expect(inspection.sizeFieldOffset).toBe(sizeFieldOffset)
      expect(inspection.sizeFieldLength).toBe(expectedWidth)
      expect(inspection.nestedClusterCount).toBe(2)

      // Exact same length, ONLY the size field changed, every other byte identical.
      expect(fixed!.length).toBe(buffer.length)
      expect(fixed!.subarray(0, sizeFieldOffset)).toEqual(buffer.subarray(0, sizeFieldOffset))
      expect(fixed!.subarray(sizeFieldOffset, sizeFieldOffset + expectedWidth)).toEqual(expectedReplacement)
      expect(fixed!.subarray(sizeFieldOffset + expectedWidth)).toEqual(
        buffer.subarray(sizeFieldOffset + expectedWidth),
      )

      // Already-repaired file is skipped on subsequent inspection.
      const second = inspectWebmForNestedCluster(fixed!)
      expect(second.needsRepair).toBe(false)
      expect(second.reason).toBe('first-cluster-unknown-size')
    }
  })

  it('skips valid WebM files, including ones whose SimpleBlock payload contains Cluster-like bytes', () => {
    const valid = buildValidFiniteWebm()
    expect(inspectWebmForNestedCluster(valid)).toEqual({
      needsRepair: false,
      reason: 'no-nested-cluster',
    })

    // Embed a fake unknown-size Cluster header inside a SimpleBlock payload.
    // Byte-pattern scanning would false-positive; EBML parsing must skip it.
    const fakeClusterBytes = Buffer.concat([
      encodeId(CLUSTER_ID),
      UNKNOWN_SIZE_8,
      ebml(0xe7, uintBuf(1000)),
      simpleBlock(1, 0, Buffer.from([1, 2, 3])),
    ])
    const withFakeClusterInPayload = buildValidFiniteWebm(fakeClusterBytes)
    expect(inspectWebmForNestedCluster(withFakeClusterInPayload)).toEqual({
      needsRepair: false,
      reason: 'no-nested-cluster',
    })
  })

  it('skips original MediaRecorder WebM (already unknown-size) and non-WebM files', () => {
    expect(inspectWebmForNestedCluster(buildOriginalMediaRecorderWebm())).toEqual({
      needsRepair: false,
      reason: 'first-cluster-unknown-size',
    })

    const { header: mkvHeader, prefix } = buildHeaderAndPrefix('matroska')
    const mkv = Buffer.concat([mkvHeader, ebml(SEGMENT_ID, prefix)])
    expect(inspectWebmForNestedCluster(mkv).needsRepair).toBe(false)
    expect(inspectWebmForNestedCluster(Buffer.from('not a webm file at all')).needsRepair).toBe(false)
  })

  it('defaults to dry-run and repairs via temp file + rename preserving mode and owner with --apply', async () => {
    const dir = await makeTempDir()
    const badPath = path.join(dir, 'corrupted.webm')
    const goodPath = path.join(dir, 'valid.webm')
    const linkPath = path.join(dir, 'link.webm')
    const otherPath = path.join(dir, 'ignore.mp4')

    const { buffer: badBytes, sizeFieldOffset, sizeFieldLength } = buildCorruptedWebm()
    await writeFile(badPath, badBytes)
    await chmod(badPath, 0o640)
    await writeFile(goodPath, buildValidFiniteWebm())
    await writeFile(otherPath, Buffer.from('00000018ftypmp42'))
    await symlink(badPath, linkPath)

    const beforeStat = await lstat(badPath)

    // Dry-run does not modify the file.
    const dryResults = await scanAndRepair([dir], { apply: false })
    expect(dryResults.map(r => [path.basename(r.filePath), r.status])).toEqual([
      ['corrupted.webm', 'would-repair'],
      ['valid.webm', 'skipped'],
    ])
    expect(await readFile(badPath)).toEqual(badBytes)

    // Apply repairs atomically, preserves mode & owner, and leaves no temp files.
    const applyRes = await repairWebmFile(badPath, { apply: true })
    expect(applyRes.status).toBe('repaired')

    const afterStat = await lstat(badPath)
    expect(afterStat.mode & 0o7777).toBe(0o640)
    expect(afterStat.uid).toBe(beforeStat.uid)
    expect(afterStat.gid).toBe(beforeStat.gid)

    const afterBytes = await readFile(badPath)
    expect(afterBytes.length).toBe(badBytes.length)
    expect(afterBytes.subarray(sizeFieldOffset, sizeFieldOffset + sizeFieldLength)).toEqual(
      Buffer.from([0x3f, 0xff, 0xff]),
    )

    const entries = await readdir(dir)
    expect(entries.some(name => name.endsWith('.tmp'))).toBe(false)

    // Re-running skips already repaired file.
    const secondRes = await repairWebmFile(badPath, { apply: true })
    expect(secondRes.status).toBe('skipped')
  })

  it('runs standalone via Node 22 CLI in dry-run and --apply modes', async () => {
    const dir = await makeTempDir()
    const badPath = path.join(dir, 'clip.webm')
    const { buffer: badBytes } = buildCorruptedWebm()
    await writeFile(badPath, badBytes)

    const dryRun = await execFileAsync(process.execPath, [scriptPath, dir])
    expect(dryRun.stdout).toContain('WOULD REPAIR')
    expect(dryRun.stdout).toContain('3F FF FF')
    expect(dryRun.stdout).toContain('Summary (dry-run): scanned=1, targets=1, skipped=0')
    expect(await readFile(badPath)).toEqual(badBytes)

    const applied = await execFileAsync(process.execPath, [scriptPath, '--apply', dir])
    expect(applied.stdout).toContain('REPAIRED')
    expect(applied.stdout).toContain('Summary (apply): scanned=1, repaired=1, skipped=0')
    expect(inspectWebmForNestedCluster(await readFile(badPath)).needsRepair).toBe(false)

    const secondApply = await execFileAsync(process.execPath, [scriptPath, '--apply', dir])
    expect(secondApply.stdout).toContain('Summary (apply): scanned=1, repaired=0, skipped=1')
  })
})
