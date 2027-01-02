import type { Scene } from '../game/machine'
import { openVideo } from '../media/source'

function waitFor(video: HTMLVideoElement, event: 'loadeddata' | 'seeked', signal: AbortSignal, start: () => void) {
  signal.throwIfAborted()
  return new Promise<void>((resolve, reject) => {
    const listeners = new AbortController()
    const finish = (error?: unknown) => {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      listeners.abort()
      if (error) reject(error)
      else resolve()
    }
    const abort = () => finish(signal.reason)
    const timer = setTimeout(() => finish(new Error(`No ${event}`)), 6000)
    signal.addEventListener('abort', abort, { once: true })
    video.addEventListener(event, () => finish(), { signal: listeners.signal })
    video.addEventListener('error', () => finish(new Error('Unreadable video')), { signal: listeners.signal })
    try { start() } catch (error) { finish(error) }
  })
}

export async function openClip(scene: Scene, signal: AbortSignal) {
  if (!scene.video) return null
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.preload = 'auto'
  let release: (() => void) | undefined
  const close = () => {
    video.removeAttribute('src')
    video.load()
    release?.()
  }
  try {
    signal.throwIfAborted()
    const opened = await openVideo(scene.video, signal)
    release = opened.release
    await waitFor(video, 'loadeddata', signal, () => { video.src = opened.url })
    if (!video.videoWidth || !video.videoHeight) throw new Error('Missing video track')
    const recordedSeconds = scene.lengthMs > 0 ? scene.lengthMs / 1000 : Infinity
    const duration = Math.min(recordedSeconds, video.duration > 0 ? video.duration : Infinity)
    return {
      video,
      duration: Number.isFinite(duration) ? duration : 0,
      async seek(seconds: number) {
        if (video.currentTime !== seconds) {
          await waitFor(video, 'seeked', signal, () => { video.currentTime = seconds })
        }
      },
      close,
    }
  } catch {
    close()
    return null
  }
}
