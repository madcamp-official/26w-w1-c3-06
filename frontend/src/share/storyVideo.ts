/*! Mediabunny source and license: /licenses/mediabunny.txt */
import { BufferTarget, canEncodeVideo, CanvasSource, Mp4OutputFormat, Output, type VideoEncodingConfig } from 'mediabunny'
import type { GameRecord } from '../game/machine'
import type { ActorResult } from '../game/results'
import { openPhotoFrames } from './photo'

const width = 1080
const height = 1920
const frameRate = 30
/** Seconds. */
const longestTake = 5
const bitrate = 8_000_000
const maxBytes = 10 * 1024 * 1024
const encoding: VideoEncodingConfig = {
  codec: 'avc',
  fullCodecString: 'avc1.4d0028',
  bitrate,
  latencyMode: 'quality',
  keyFrameInterval: 1,
}

export function canMakeStoryVideo() {
  return canEncodeVideo('avc', { ...encoding, width, height, frameRate })
}

export async function makeStoryVideo(record: GameRecord, actor: ActorResult | undefined, cancelled: AbortSignal) {
  const controller = new AbortController()
  const cancel = () => controller.abort(cancelled.reason)
  if (cancelled.aborted) cancel()
  cancelled.addEventListener('abort', cancel, { once: true })
  const timer = setTimeout(() => controller.abort(new Error('Story video production timed out')), 15_000)
  const { signal } = controller
  try {
    const frames = await openPhotoFrames(record, actor, signal)
    try {
      if (!frames.animated) return null
      const seconds = Math.min(frames.duration, longestTake)
      const count = Math.max(1, Math.round(seconds * frameRate))
      const draw = frames.renderer(width, height)
      const canvas = await draw(0, count, seconds)
      const target = new BufferTarget()
      const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target })
      const source = new CanvasSource(canvas, encoding)
      output.addVideoTrack(source, { frameRate })
      const stop = () => { void output.cancel().catch(() => undefined) }
      signal.addEventListener('abort', stop, { once: true })
      try {
        signal.throwIfAborted()
        await output.start()
        for (let index = 0; index < count; index++) {
          if (index > 0) await draw(index, count, seconds)
          signal.throwIfAborted()
          if (!frames.animated) return null
          await source.add(index / frameRate, 1 / frameRate)
        }
        await output.finalize()
        signal.throwIfAborted()
        const bytes = target.buffer
        return bytes && bytes.byteLength <= maxBytes ? new Blob([bytes], { type: 'video/mp4' }) : null
      } finally {
        signal.removeEventListener('abort', stop)
        if (output.state === 'started' || output.state === 'pending') await output.cancel().catch(() => undefined)
      }
    } finally {
      frames.close()
    }
  } finally {
    clearTimeout(timer)
    cancelled.removeEventListener('abort', cancel)
  }
}
