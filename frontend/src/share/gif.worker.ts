import { gifEncoder } from './gifEncoding'

export type GifRequest =
  | { kind: 'frame'; rgba: ArrayBuffer; width: number; height: number; delay: number }
  | { kind: 'finish' }

export type GifReply = { kind: 'frame'; size: number } | { kind: 'finish'; bytes: ArrayBuffer | null }

const encoder = gifEncoder()
self.onmessage = ({ data }: MessageEvent<GifRequest>) => {
  if (data.kind === 'frame') {
    encoder.frame(new Uint8ClampedArray(data.rgba), data.width, data.height, data.delay)
    self.postMessage({ kind: 'frame', size: encoder.size } satisfies GifReply)
  } else {
    const bytes = encoder.finish()
    self.postMessage({ kind: 'finish', bytes } satisfies GifReply, { transfer: bytes ? [bytes] : [] })
  }
}
