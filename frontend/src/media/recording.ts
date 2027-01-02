const mimeTypes = [
  'video/webm;codecs=vp8,opus',
  'video/webm;codecs=vp9,opus',
  'video/webm',
  'video/mp4',
]

export interface CapturedScene {
  video: Blob | null
  lengthMs: number
}

export function recordScene(stream: MediaStream | null): {
  finish: () => Promise<CapturedScene>
  cancel: () => void
} {
  const started = performance.now()
  const chunks: Blob[] = []
  let recorder: MediaRecorder | undefined
  let remuxer: Promise<typeof import('./remuxWebm')> | undefined
  let settle: (video: Blob | null) => void = () => undefined
  const recorded = new Promise<Blob | null>(resolve => { settle = resolve })
  try {
    if (stream?.getVideoTracks().some(track => track.readyState === 'live') && typeof MediaRecorder !== 'undefined') {
      const mimeType = mimeTypes.find(type => MediaRecorder.isTypeSupported(type))
      const active = new MediaRecorder(stream, {
        ...(mimeType ? { mimeType } : {}),
        videoBitsPerSecond: 600_000,
        audioBitsPerSecond: 48_000,
      })
      active.ondataavailable = event => { if (event.data.size) chunks.push(event.data) }
      active.onstop = () => {
        settle(chunks.length ? new Blob(chunks, { type: active.mimeType || chunks[0].type }) : null)
      }
      active.onerror = () => settle(null)
      active.start(250)
      recorder = active
      if ((active.mimeType || mimeType || '').startsWith('video/webm')) {
        remuxer = import('./remuxWebm')
        void remuxer.catch(() => undefined)
      }
    } else {
      settle(null)
    }
  } catch {
    settle(null)
  }

  function stop() {
    try {
      if (recorder && recorder.state !== 'inactive') recorder.stop()
    } catch {
      settle(null)
    }
  }

  return {
    async finish() {
      const lengthMs = Math.round(performance.now() - started)
      const limit = window.setTimeout(() => settle(null), 650)
      stop()
      let video = await recorded
      clearTimeout(limit)
      if (video?.type.startsWith('video/webm')) {
        try {
          const { remuxWebm } = await (remuxer ?? import('./remuxWebm'))
          video = await remuxWebm(video)
        } catch {
          // The playback component can still play the original stream.
        }
      }
      return { video, lengthMs }
    },
    cancel() {
      settle(null)
      stop()
    },
  }
}
