import { expect, it } from 'vitest'
import { nameSize } from './nameSize'

it('shrinks a name to one line and stops at the smallest size', () => {
  const limits = { min: 40, max: 104 }
  expect(nameSize('지우', 266, limits)).toBe(104)
  expect(nameSize('이서진', 266, limits)).toBe(100)
  expect(nameSize('남궁서진', 266, limits)).toBe(75)
  expect(nameSize('가'.repeat(16), 266, limits)).toBe(40)
  expect(nameSize('WWWW', 266, limits)).toBeLessThan(nameSize('iiii', 266, limits))
})
