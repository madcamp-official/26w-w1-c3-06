export const gifLimit = 5 * 1024 * 1024
export const loopSeconds = 3

const sizes = [
  { width: 540, height: 960, count: 24 },
  { width: 432, height: 768, count: 20 },
  { width: 360, height: 640, count: 16 },
]

export type GifSize = typeof sizes[number]

/** GIF delays are stored in centiseconds. Round the endpoints to keep the total exact. */
export function gifDelay(index: number, count: number) {
  const step = loopSeconds * 100 / count
  return (Math.round((index + 1) * step) - Math.round(index * step)) * 10
}

export async function fitGif(encode: (settings: GifSize) => Promise<Blob | 'oversize' | null>) {
  for (const size of sizes) {
    const result = await encode(size)
    if (result === null || (result !== 'oversize' && result.size <= gifLimit)) return result
  }
  return null
}
