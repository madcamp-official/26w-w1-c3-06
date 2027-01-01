import { expect, it } from 'vitest'
import { emotions } from '../game/emotions'
import { stageInk } from './Stage'

function luminance(hex: string): number {
  return [1, 3, 5].map(index => parseInt(hex.slice(index, index + 2), 16) / 255)
    .map(component => component <= 0.04045 ? component / 12.92 : ((component + 0.055) / 1.055) ** 2.4)
    .reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0)
}

it('keeps normal text above 4.5:1 contrast on all 58 Figma emotion colors', () => {
  for (const { color, name } of emotions) {
    const foreground = luminance(stageInk(color))
    const background = luminance(color)
    const ratio = (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05)
    expect(ratio, name).toBeGreaterThanOrEqual(4.5)
  }
})
