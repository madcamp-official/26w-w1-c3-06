import { BufferSource, EncodedPacketSink, Input, WEBM } from 'mediabunny'
import { afterEach, expect, it, vi } from 'vitest'
import { recordScene } from './recording'
import { remuxWebm } from './remuxWebm'

afterEach(() => vi.unstubAllGlobals())

const EBML_ID = 0x1a45dfa3
const SEGMENT_ID = 0x18538067
const INFO_ID = 0x1549a966
const TRACKS_ID = 0x1654ae6b
const CLUSTER_ID = 0x1f43b675
const CUES_ID = 0x1c53bb6b
const TIMESTAMP_SCALE_ID = 0x2ad7b1
const DURATION_ID = 0x4489
const LEVEL1_IDS = new Set([0x114d9b74, INFO_ID, TRACKS_ID, CLUSTER_ID, CUES_ID, 0x1254c367, 0x1941a469, 0x1043a770])

const UNKNOWN_SIZE_8 = new Uint8Array([0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff])

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(new ArrayBuffer(total))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

function encodeId(id: number): Uint8Array {
  const bytes: number[] = []
  let value = id
  while (value > 0) {
    bytes.unshift(value & 0xff)
    value = Math.floor(value / 256)
  }
  return new Uint8Array(bytes)
}

function encodeVintSize(size: number): Uint8Array {
  let width = 1
  while (width < 8 && size >= 2 ** (7 * width) - 1) width++
  const out = new Uint8Array(width)
  let value = size
  for (let i = width - 1; i >= 0; i--) {
    out[i] = value & 0xff
    value = Math.floor(value / 256)
  }
  out[0] |= 1 << (8 - width)
  return out
}

function ebmlElement(id: number, body: Uint8Array, unknownSize = false): Uint8Array {
  return concat(encodeId(id), unknownSize ? UNKNOWN_SIZE_8 : encodeVintSize(body.length), body)
}

function uintBytes(value: number): Uint8Array {
  if (value === 0) return new Uint8Array([0])
  const bytes: number[] = []
  let v = value
  while (v > 0) {
    bytes.unshift(v & 0xff)
    v = Math.floor(v / 256)
  }
  return new Uint8Array(bytes)
}

function float64Bytes(value: number): Uint8Array {
  const buf = new ArrayBuffer(8)
  new DataView(buf).setFloat64(0, value, false)
  return new Uint8Array(buf)
}

function asciiBytes(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}

function simpleBlock(trackNumber: number, relativeTimestampMs: number, keyframe: boolean, payload: Uint8Array): Uint8Array {
  const header = new Uint8Array(4)
  const view = new DataView(header.buffer)
  view.setUint8(0, 0x80 | trackNumber)
  view.setInt16(1, relativeTimestampMs, false)
  view.setUint8(3, keyframe ? 0x80 : 0x00)
  return ebmlElement(0xa3, concat(header, payload))
}

function vp8Keyframe(width: number, height: number, seed: number): Uint8Array {
  // Minimal valid VP8 keyframe header (show_frame=1, keyframe bit=0, start code 9d 01 2a)
  return new Uint8Array([
    0x10, 0x00, 0x00,
    0x9d, 0x01, 0x2a,
    width & 0xff, (width >> 8) & 0x3f,
    height & 0xff, (height >> 8) & 0x3f,
    seed & 0xff, 0xaa, 0x55, 0x01,
  ])
}

function vp8DeltaFrame(seed: number): Uint8Array {
  // Bit 0 = 1 marks a VP8 interframe
  return new Uint8Array([0x11, 0x00, 0x00, seed & 0xff, 0xbb, 0xcc])
}

function opusHead(channels = 2, sampleRate = 48000): Uint8Array {
  const out = new Uint8Array(19)
  out.set(asciiBytes('OpusHead'), 0)
  out[8] = 1
  out[9] = channels
  const view = new DataView(out.buffer)
  view.setUint16(10, 0, true)
  view.setUint32(12, sampleRate, true)
  view.setInt16(16, 0, true)
  out[18] = 0
  return out
}

function opusPacket(seed: number): Uint8Array {
  // Valid 20ms stereo CELT-only Opus packet header (0xf8) + distinct payload bytes
  return new Uint8Array([0xf8, 0xff, 0xfe, seed & 0xff])
}

/**
 * Builds a MediaRecorder-style WebM with an unknown-size Segment, no Duration/Cues,
 * and three unknown-size Clusters spanning 2500ms.
 */
function buildMultiClusterMediaRecorderWebm(): Uint8Array<ArrayBuffer> {
  const ebmlHeader = ebmlElement(
    EBML_ID,
    concat(
      ebmlElement(0x4286, uintBytes(1)),
      ebmlElement(0x42f7, uintBytes(1)),
      ebmlElement(0x42f2, uintBytes(4)),
      ebmlElement(0x42f3, uintBytes(8)),
      ebmlElement(0x4282, asciiBytes('webm')),
      ebmlElement(0x4287, uintBytes(4)),
      ebmlElement(0x4285, uintBytes(2)),
    ),
  )

  const info = ebmlElement(
    INFO_ID,
    concat(
      ebmlElement(TIMESTAMP_SCALE_ID, uintBytes(1_000_000)),
      ebmlElement(0x4d80, asciiBytes('Chrome')),
      ebmlElement(0x5741, asciiBytes('Chrome')),
    ),
  )

  const videoTrack = ebmlElement(
    0xae,
    concat(
      ebmlElement(0xd7, uintBytes(1)),
      ebmlElement(0x73c5, uintBytes(1)),
      ebmlElement(0x83, uintBytes(1)),
      ebmlElement(0x86, asciiBytes('V_VP8')),
      ebmlElement(0xe0, concat(ebmlElement(0xb0, uintBytes(64)), ebmlElement(0xba, uintBytes(48)))),
    ),
  )

  const audioTrack = ebmlElement(
    0xae,
    concat(
      ebmlElement(0xd7, uintBytes(2)),
      ebmlElement(0x73c5, uintBytes(2)),
      ebmlElement(0x83, uintBytes(2)),
      ebmlElement(0x86, asciiBytes('A_OPUS')),
      ebmlElement(0x63a2, opusHead()),
      ebmlElement(0xe1, concat(ebmlElement(0xb5, float64Bytes(48000)), ebmlElement(0x9f, uintBytes(2)))),
    ),
  )

  const tracks = ebmlElement(TRACKS_ID, concat(videoTrack, audioTrack))

  const cluster1 = ebmlElement(
    CLUSTER_ID,
    concat(
      ebmlElement(0xe7, uintBytes(0)),
      simpleBlock(1, 0, true, vp8Keyframe(64, 48, 1)),
      simpleBlock(2, 0, true, opusPacket(1)),
      simpleBlock(1, 500, false, vp8DeltaFrame(2)),
      simpleBlock(2, 500, true, opusPacket(2)),
    ),
    true,
  )

  const cluster2 = ebmlElement(
    CLUSTER_ID,
    concat(
      ebmlElement(0xe7, uintBytes(1000)),
      simpleBlock(1, 0, true, vp8Keyframe(64, 48, 3)),
      simpleBlock(2, 0, true, opusPacket(3)),
      simpleBlock(1, 500, false, vp8DeltaFrame(4)),
      simpleBlock(2, 500, true, opusPacket(4)),
    ),
    true,
  )

  const cluster3 = ebmlElement(
    CLUSTER_ID,
    concat(
      ebmlElement(0xe7, uintBytes(2000)),
      simpleBlock(1, 0, true, vp8Keyframe(64, 48, 5)),
      simpleBlock(2, 0, true, opusPacket(5)),
      simpleBlock(1, 480, false, vp8DeltaFrame(6)),
      simpleBlock(2, 480, true, opusPacket(6)),
    ),
    true,
  )

  const segmentBody = concat(info, tracks, cluster1, cluster2, cluster3)
  return concat(ebmlHeader, ebmlElement(SEGMENT_ID, segmentBody, true))
}

interface ParsedVint {
  value: number
  length: number
  unknown: boolean
}

function readVint(bytes: Uint8Array, offset: number, isId: boolean): ParsedVint | null {
  if (offset >= bytes.length) return null
  const first = bytes[offset]
  if (first === 0) return null
  let mask = 0x80
  let length = 1
  while ((first & mask) === 0 && length <= 8) {
    mask >>= 1
    length++
  }
  if (length > 8 || offset + length > bytes.length) return null
  let value = isId ? first : first & (mask - 1)
  let allOnes = !isId && (first & (mask - 1)) === mask - 1
  for (let i = 1; i < length; i++) {
    const byte = bytes[offset + i]
    value = value * 256 + byte
    if (!isId && byte !== 0xff) allOnes = false
  }
  return { value, length, unknown: !isId && allOnes }
}

function inspectWebmStructure(bytes: Uint8Array) {
  let pos = 0
  let durationMs: number | null = null
  let hasCues = false
  let clusterCount = 0
  let finiteClusterNestedCount = 0

  while (pos < bytes.length) {
    const id = readVint(bytes, pos, true)
    if (!id) break
    const size = readVint(bytes, pos + id.length, false)
    if (!size) break
    const dataStart = pos + id.length + size.length
    const dataEnd = size.unknown ? bytes.length : Math.min(bytes.length, dataStart + size.value)

    if (id.value === SEGMENT_ID) {
      let segPos = dataStart
      let timestampScale = 1_000_000
      let rawDuration: number | null = null

      while (segPos < dataEnd) {
        const childId = readVint(bytes, segPos, true)
        if (!childId) break
        const childSize = readVint(bytes, segPos + childId.length, false)
        if (!childSize) break
        const childStart = segPos + childId.length + childSize.length
        let childEnd = childSize.unknown ? dataEnd : Math.min(dataEnd, childStart + childSize.value)

        if (childId.value === INFO_ID) {
          let infoPos = childStart
          while (infoPos < childEnd) {
            const fieldId = readVint(bytes, infoPos, true)
            const fieldSize = fieldId && readVint(bytes, infoPos + fieldId.length, false)
            if (!fieldId || !fieldSize || fieldSize.unknown) break
            const fieldStart = infoPos + fieldId.length + fieldSize.length
            const fieldLen = fieldSize.value
            if (fieldId.value === TIMESTAMP_SCALE_ID) {
              let v = 0
              for (let i = 0; i < fieldLen; i++) v = v * 256 + bytes[fieldStart + i]
              timestampScale = v
            } else if (fieldId.value === DURATION_ID) {
              const view = new DataView(bytes.buffer, bytes.byteOffset + fieldStart, fieldLen)
              rawDuration = fieldLen === 4 ? view.getFloat32(0, false) : view.getFloat64(0, false)
            }
            infoPos = fieldStart + fieldLen
          }
        } else if (childId.value === CUES_ID) {
          hasCues = true
        } else if (childId.value === CLUSTER_ID) {
          clusterCount++
          if (childSize.unknown) {
            let k = childStart
            while (k < dataEnd) {
              const subId = readVint(bytes, k, true)
              if (!subId || LEVEL1_IDS.has(subId.value)) break
              const subSize = readVint(bytes, k + subId.length, false)
              if (!subSize || subSize.unknown) { k = dataEnd; break }
              k = k + subId.length + subSize.length + subSize.value
            }
            childEnd = k
          } else {
            let k = childStart
            while (k < childEnd) {
              const subId = readVint(bytes, k, true)
              if (!subId) break
              if (subId.value === CLUSTER_ID) {
                finiteClusterNestedCount++
                break
              }
              const subSize = readVint(bytes, k + subId.length, false)
              if (!subSize || subSize.unknown) break
              k = k + subId.length + subSize.length + subSize.value
            }
          }
        }

        segPos = childEnd
      }

      if (rawDuration !== null) {
        durationMs = (rawDuration * timestampScale) / 1_000_000
      }
    }

    pos = dataEnd
  }

  return { durationMs, hasCues, clusterCount, finiteClusterNestedCount }
}

async function extractTrackPayloads(bytes: Uint8Array) {
  const input = new Input({ formats: [WEBM], source: new BufferSource(bytes) })
  try {
    const result: Array<{ type: string; packets: Uint8Array[] }> = []
    for (const track of await input.getTracks()) {
      const sink = new EncodedPacketSink(track)
      const packets: Uint8Array[] = []
      for await (const packet of sink.packets()) {
        packets.push(new Uint8Array(packet.data))
      }
      result.push({ type: track.type, packets })
    }
    return result
  } finally {
    input.dispose()
  }
}

it('remuxes a multi-cluster MediaRecorder WebM without re-encoding, nested clusters, or losing duration/cues', async () => {
  const rawBytes = buildMultiClusterMediaRecorderWebm()
  const rawInfo = inspectWebmStructure(rawBytes)
  expect(rawInfo.clusterCount).toBe(3)
  expect(rawInfo.durationMs).toBeNull()
  expect(rawInfo.hasCues).toBe(false)

  // Ensure WebCodecs encoders/decoders are absent so remuxing cannot re-encode.
  expect(globalThis.VideoEncoder).toBeUndefined()
  expect(globalThis.AudioEncoder).toBeUndefined()

  const rawBlob = new Blob([rawBytes], { type: 'video/webm;codecs=vp8,opus' })
  const remuxed = await remuxWebm(rawBlob)
  const remuxedBytes = new Uint8Array(await remuxed.arrayBuffer())

  // Matches backend/src/media/validation.ts rules (base MIME + EBML header + "webm" doctype in first 64 bytes).
  expect(remuxed.type.split(';')[0]?.trim().toLowerCase()).toBe('video/webm')
  expect(Array.from(remuxedBytes.subarray(0, 4))).toEqual([0x1a, 0x45, 0xdf, 0xa3])
  expect(new TextDecoder().decode(remuxedBytes.subarray(0, 64))).toContain('webm')

  const structure = inspectWebmStructure(remuxedBytes)
  expect(structure.clusterCount).toBeGreaterThanOrEqual(2)
  expect(structure.finiteClusterNestedCount).toBe(0)
  expect(structure.hasCues).toBe(true)
  expect(structure.durationMs).not.toBeNull()
  expect(structure.durationMs!).toBeGreaterThanOrEqual(2480)
  expect(structure.durationMs!).toBeLessThanOrEqual(2600)

  // Packet payloads are copied verbatim without re-encoding.
  const rawPayloads = await extractTrackPayloads(rawBytes)
  const remuxedPayloads = await extractTrackPayloads(remuxedBytes)
  expect(remuxedPayloads).toEqual(rawPayloads)
})

it('remuxes recorded WebM blobs in recordScene and falls back to the original blob on failure', async () => {
  vi.stubGlobal('window', { setTimeout: globalThis.setTimeout.bind(globalThis) })
  const liveStream = { getVideoTracks: () => [{ readyState: 'live' }] } as unknown as MediaStream

  function stubRecorder(chunksToEmit: Uint8Array<ArrayBuffer>[], mimeType = 'video/webm;codecs=vp8,opus') {
    class MockMediaRecorder {
      static isTypeSupported = (type: string) => type === mimeType
      mimeType = mimeType
      state: 'inactive' | 'recording' = 'inactive'
      ondataavailable: ((event: { data: Blob }) => void) | null = null
      onstop: (() => void) | null = null
      onerror: (() => void) | null = null

      start() {
        this.state = 'recording'
      }

      stop() {
        this.state = 'inactive'
        for (const chunk of chunksToEmit) {
          this.ondataavailable?.({ data: new Blob([chunk], { type: this.mimeType }) })
        }
        this.onstop?.()
      }
    }
    vi.stubGlobal('MediaRecorder', MockMediaRecorder)
  }

  // Happy path: multi-cluster MediaRecorder WebM is remuxed cleanly.
  const rawWebm = buildMultiClusterMediaRecorderWebm()
  stubRecorder([rawWebm.subarray(0, 120), rawWebm.subarray(120)])
  const happy = await recordScene(liveStream).finish()
  expect(happy.video).not.toBeNull()
  expect(happy.video!.type.split(';')[0]).toBe('video/webm')
  const happyStructure = inspectWebmStructure(new Uint8Array(await happy.video!.arrayBuffer()))
  expect(happyStructure.finiteClusterNestedCount).toBe(0)
  expect(happyStructure.hasCues).toBe(true)
  expect(happyStructure.durationMs).toBeGreaterThanOrEqual(2480)

  // Failure path: unparseable WebM falls back to the original Blob.
  const brokenBytes = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x00, 0x01, 0x02, 0x03])
  stubRecorder([brokenBytes])
  const fallback = await recordScene(liveStream).finish()
  expect(fallback.video).not.toBeNull()
  expect(new Uint8Array(await fallback.video!.arrayBuffer())).toEqual(brokenBytes)
})
