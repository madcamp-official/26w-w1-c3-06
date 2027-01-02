import type { GameRecord } from '../game/machine'
import type { ActorResult } from '../game/results'
import type { GifReply, GifRequest } from './gif.worker'
import { fitGif, gifDelay, gifLimit, loopSeconds } from './gifSettings'
import { openPhotoFrames } from './photo'

function encode(worker: Worker, data: GifRequest, signal: AbortSignal, transfer: Transferable[] = []) {
  signal.throwIfAborted()
  return new Promise<GifReply>((resolve, reject) => {
    const cleanup = () => {
      signal.removeEventListener('abort', abort)
      worker.onmessage = worker.onerror = worker.onmessageerror = null
    }
    const fail = (error: unknown) => { cleanup(); reject(error) }
    const abort = () => fail(signal.reason)
    worker.onmessage = (event: MessageEvent<GifReply>) => { cleanup(); resolve(event.data) }
    worker.onerror = worker.onmessageerror = () => fail(new Error('Could not encode GIF'))
    signal.addEventListener('abort', abort, { once: true })
    try { worker.postMessage(data, transfer) } catch (error) { fail(error) }
  })
}

export async function animatedPhoto(record: GameRecord, actor: ActorResult | undefined, cancelled: AbortSignal) {
  const controller = new AbortController()
  const abort = () => controller.abort(cancelled.reason)
  if (cancelled.aborted) abort()
  cancelled.addEventListener('abort', abort, { once: true })
  const timeout = setTimeout(() => controller.abort(new Error('GIF production timed out')), 9000)
  const { signal } = controller
  try {
    const frames = await openPhotoFrames(record, actor, signal)
    try {
      if (!frames.animated) return null
      return await fitGif(async ({ width, height, count }) => {
        signal.throwIfAborted()
        const draw = frames.renderer(width, height, true)
        const worker = new Worker(new URL('./gif.worker.ts', import.meta.url), { type: 'module' })
        try {
          for (let index = 0; index < count; index++) {
            const frame = await draw(index, count, loopSeconds)
            if (!frames.animated) return null
            const rgba = frame.getContext('2d')!.getImageData(0, 0, width, height).data.buffer
            const reply = await encode(worker, { kind: 'frame', rgba, width, height, delay: gifDelay(index, count) }, signal, [rgba])
            if (reply.kind !== 'frame') throw new Error('Unexpected GIF worker response')
            if (reply.size > gifLimit) return 'oversize'
          }
          const reply = await encode(worker, { kind: 'finish' }, signal)
          return reply.kind === 'finish' && reply.bytes ? new Blob([reply.bytes], { type: 'image/gif' }) : null
        } finally {
          worker.terminate()
        }
      })
    } finally {
      frames.close()
    }
  } finally {
    cancelled.removeEventListener('abort', abort)
    clearTimeout(timeout)
  }
}
