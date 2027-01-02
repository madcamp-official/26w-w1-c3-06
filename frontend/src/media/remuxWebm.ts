/*! Mediabunny source and license: /licenses/mediabunny.txt */
import {
  BufferSource,
  BufferTarget,
  EncodedAudioPacketSource,
  EncodedPacketSink,
  EncodedVideoPacketSource,
  Input,
  Output,
  WEBM,
  WebMOutputFormat,
  type EncodedPacket,
} from 'mediabunny'

interface TrackCopyJob {
  sink: EncodedPacketSink
  firstPacket: EncodedPacket
  pump: (packet: EncodedPacket, first: boolean) => Promise<void>
  close: () => void
}

/**
 * Remuxes a MediaRecorder WebM blob without re-encoding so the resulting file
 * has clean finite-size Clusters, Segment Duration, and Cues.
 */
export async function remuxWebm(blob: Blob): Promise<Blob> {
  const bytes = await blob.arrayBuffer()
  const input = new Input({
    formats: [WEBM],
    source: new BufferSource(bytes),
  })
  const format = new WebMOutputFormat()
  const target = new BufferTarget()
  const output = new Output({ format, target })

  try {
    const tracks = await input.getTracks()
    const supported = new Set(format.getSupportedCodecs())
    const jobs: TrackCopyJob[] = []
    let hasVideo = false

    for (const track of tracks) {
      if (track.isVideoTrack()) {
        const codec = await track.getCodec()
        if (!codec || !supported.has(codec)) {
          throw new Error(`Unsupported WebM video codec for remux: ${codec ?? 'unknown'}`)
        }
        const sink = new EncodedPacketSink(track)
        const firstPacket = await sink.getFirstKeyPacket()
        if (!firstPacket) {
          throw new Error('WebM video track has no key packet')
        }
        const decoderConfig = await track.getDecoderConfig()
        if (!decoderConfig) {
          throw new Error('WebM video track is missing decoder config')
        }
        const source = new EncodedVideoPacketSource(codec)
        output.addVideoTrack(source, { rotation: track.rotation, decoderConfig })
        hasVideo = true
        jobs.push({
          sink,
          firstPacket,
          pump: (packet, first) => source.add(packet, first ? { decoderConfig } : undefined),
          close: () => source.close(),
        })
      } else if (track.isAudioTrack()) {
        const codec = await track.getCodec()
        if (!codec || !supported.has(codec)) {
          throw new Error(`Unsupported WebM audio codec for remux: ${codec ?? 'unknown'}`)
        }
        const sink = new EncodedPacketSink(track)
        const firstPacket = await sink.getFirstKeyPacket()
        if (!firstPacket) {
          continue
        }
        const decoderConfig = await track.getDecoderConfig()
        if (!decoderConfig) {
          throw new Error('WebM audio track is missing decoder config')
        }
        const source = new EncodedAudioPacketSource(codec)
        output.addAudioTrack(source, { decoderConfig })
        jobs.push({
          sink,
          firstPacket,
          pump: (packet, first) => source.add(packet, first ? { decoderConfig } : undefined),
          close: () => source.close(),
        })
      } else {
        throw new Error(`Unsupported WebM track type: ${track.type}`)
      }
    }

    if (!hasVideo || !output.hasEnoughTracks()) {
      throw new Error('WebM recording has no remuxable video track')
    }

    await output.start()
    await Promise.all(jobs.map(async job => {
      let first = true
      for await (const packet of job.sink.packets(job.firstPacket)) {
        await job.pump(packet, first)
        first = false
      }
      job.close()
    }))
    await output.finalize()

    const buffer = target.buffer
    if (!buffer || buffer.byteLength === 0) {
      throw new Error('Remuxed WebM output is empty')
    }
    const mimeType = await output.getMimeType()
    const type = mimeType.startsWith('video/webm') ? mimeType : 'video/webm'
    return new Blob([buffer], { type })
  } catch (error) {
    if (output.state === 'started' || output.state === 'pending') {
      await output.cancel().catch(() => undefined)
    }
    throw error
  } finally {
    input.dispose()
  }
}
