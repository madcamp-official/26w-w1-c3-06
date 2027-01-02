import { expect, it } from 'vitest'
import { drawGame, exclusionGroups, lines, recordTime } from './draw'
import { emotions } from './emotions'

it('draws four distinct catalog entries without mixing excluded emotions', () => {
  expect(lines).toHaveLength(57)
  expect(new Set(lines).size).toBe(57)
  expect(emotions).toHaveLength(62)
  for (const startingEmotion of emotions) {
    const values = [0.98, (startingEmotion.id - 0.5) / emotions.length, 0.23, 0.74, 0.99]
    const draw = drawGame(() => values.shift()!)
    expect(draw.line).toBe(lines[55])
    expect(draw.emotions[0]).toBe(startingEmotion)
    expect(new Set(draw.emotions.map(emotion => emotion.id)).size).toBe(4)
    for (const group of exclusionGroups) {
      expect(draw.emotions.filter(emotion => group.includes(emotion.name)).length).toBeLessThanOrEqual(1)
    }
  }
})

it('gives longer lines more recording time and ignores spaces and punctuation', () => {
  expect(['사딸라!', '너 입냄새 나?', '멋지다, 연진아!', '강 프로, 식사는 잡쉈어?', '호박 고구마! 호박 고구마!', '누구인가? 지금 누가 기침 소리를 내었어?'].map(recordTime))
    .toEqual([3000, 3000, 4000, 4000, 5000, 5000])
})
