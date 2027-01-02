declare module 'gifenc' {
  type Palette = number[][]
  type Format = 'rgb444' | 'rgb565'

  export function quantize(rgba: Uint8Array | Uint8ClampedArray, colors: number, options: { format: Format }): Palette
  export function applyPalette(rgba: Uint8Array | Uint8ClampedArray, palette: Palette, format: Format): Uint8Array
  export function GIFEncoder(): {
    writeFrame(pixels: Uint8Array, width: number, height: number, options: {
      palette?: Palette
      delay: number
      dispose: number
      repeat?: number
      transparent?: boolean
    }): void
    bytesView(): Uint8Array<ArrayBuffer>
    finish(): void
  }
}
