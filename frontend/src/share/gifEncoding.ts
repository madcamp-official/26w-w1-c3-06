import { applyPalette, GIFEncoder, quantize } from 'gifenc'

// Compare against the last encoded pixel so small changes can accumulate over time.
const format = 'rgb565'
const changeThreshold = 8
const bayer = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5]

/** Anchor dithering to the full canvas so cropped GIF frames use the same pattern. */
function dither(pixels: Uint8ClampedArray, width: number, left = 0, top = 0, positions?: Uint32Array) {
  const mapped = pixels.slice()
  for (let i = 0; i < mapped.length; i += 4) {
    const pixel = positions ? positions[i / 4] : i / 4
    const x = left + pixel % width
    const y = top + Math.floor(pixel / width)
    const offset = bayer[(y % 4) * 4 + x % 4] - 7.5
    mapped[i] += offset
    mapped[i + 1] += offset
    mapped[i + 2] += offset
  }
  return mapped
}

function changedPixels(pixels: Uint8ClampedArray, previous: Uint8ClampedArray, width: number, height: number) {
  const changed = new Uint8Array(width * height)
  let left = width, top = height, right = -1, bottom = -1
  let count = 0
  for (let y = 0, p = 0; y < height; y++) {
    for (let x = 0; x < width; x++, p++) {
      const i = p * 4
      if (Math.abs(pixels[i] - previous[i]) <= changeThreshold
        && Math.abs(pixels[i + 1] - previous[i + 1]) <= changeThreshold
        && Math.abs(pixels[i + 2] - previous[i + 2]) <= changeThreshold) continue
      changed[p] = 1
      previous[i] = pixels[i]
      previous[i + 1] = pixels[i + 1]
      previous[i + 2] = pixels[i + 2]
      left = Math.min(left, x)
      top = Math.min(top, y)
      right = Math.max(right, x)
      bottom = y
      count++
    }
  }
  return { changed, count, left, top, w: right - left + 1, h: bottom - top + 1 }
}

export function gifEncoder() {
  const gif = GIFEncoder()
  let previous: Uint8ClampedArray | undefined
  let moved = false

  return {
    frame(pixels: Uint8ClampedArray, width: number, height: number, delay: number) {
      if (!previous) {
        const palette = quantize(pixels, 256, { format })
        const indexed = applyPalette(dither(pixels, width), palette, format)
        gif.writeFrame(indexed, width, height, { palette, delay, dispose: 1, repeat: 0 })
        previous = pixels
        return
      }

      const { changed, count, left, top, w, h } = changedPixels(pixels, previous, width, height)
      if (!count) {
        gif.writeFrame(new Uint8Array(1), 1, 1, { delay, transparent: true, dispose: 1 })
        return
      }

      moved = true
      const colors = new Uint8ClampedArray(count * 4)
      const positions = new Uint32Array(count)
      for (let y = 0, n = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const p = (top + y) * width + left + x
          if (!changed[p]) continue
          const i = p * 4
          colors[n * 4] = pixels[i]
          colors[n * 4 + 1] = pixels[i + 1]
          colors[n * 4 + 2] = pixels[i + 2]
          colors[n * 4 + 3] = 255
          positions[n++] = y * w + x
        }
      }
      const palette = quantize(colors, 255, { format })
      const indexed = applyPalette(dither(colors, w, left, top, positions), palette, format)
      const delta = new Uint8Array(w * h)
      for (let i = 0; i < count; i++) delta[positions[i]] = indexed[i] + 1

      // gifenc 1.0.3 puts every image at (0, 0). After the eight-byte Graphic
      // Control Extension, the image descriptor stores the two little-endian offsets.
      const descriptor = gif.bytesView().length + 8
      gif.writeFrame(delta, w, h, { palette: [[0, 0, 0], ...palette], delay, transparent: true, dispose: 1 })
      const bytes = gif.bytesView()
      if (bytes[descriptor] !== 0x2c) throw new Error('Unexpected GIF image descriptor')
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      view.setUint16(descriptor + 1, left, true)
      view.setUint16(descriptor + 3, top, true)
    },
    get size() { return gif.bytesView().length + 1 },
    finish() {
      if (!moved) return null
      gif.finish()
      return gif.bytesView().slice().buffer
    },
  }
}
