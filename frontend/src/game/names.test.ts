import { expect, it } from 'vitest'
import { distinctNames } from './names'

it('numbers repeated names in order', () => {
  expect(distinctNames(['지우', ' 지우 ', '하람', '지우'])).toEqual(['지우', '지우2', '하람', '지우3'])
  expect(distinctNames(['지우', '하람'])).toEqual(['지우', '하람'])
})

it('never collides with a name that someone typed', () => {
  expect(distinctNames(['지우', '지우', '지우2'])).toEqual(['지우', '지우3', '지우2'])
})

it('keeps numbered names within 16 characters', () => {
  const names = distinctNames(Array(4).fill('가'.repeat(16)))
  expect(new Set(names).size).toBe(4)
  for (const name of names) expect(Array.from(name).length).toBeLessThanOrEqual(16)
})
