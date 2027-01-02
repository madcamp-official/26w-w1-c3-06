import { expect, it } from 'vitest'
import { drawGame, exclusionGroups, lines } from './draw'
import { emotions } from './emotions'

it('draws four distinct catalog entries without mixing excluded emotions', () => {
  expect(lines).toHaveLength(54)
  expect(new Set(lines).size).toBe(54)
  expect(emotions).toHaveLength(58)
  for (const startingEmotion of emotions) {
    const values = [0.98, (startingEmotion.id - 0.5) / emotions.length, 0.23, 0.74, 0.99]
    const draw = drawGame(() => values.shift()!)
    expect(draw.line).toBe(lines[52])
    expect(draw.emotions[0]).toBe(startingEmotion)
    expect(new Set(draw.emotions.map(emotion => emotion.id)).size).toBe(4)
    for (const group of exclusionGroups) {
      expect(draw.emotions.filter(emotion => group.includes(emotion.name)).length).toBeLessThanOrEqual(1)
    }
  }
})
