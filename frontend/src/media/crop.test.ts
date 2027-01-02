import { expect, it } from 'vitest'
import { cropBox } from './crop'

it.each([[1920, 1080], [960, 640], [720, 1280]])('takes a centered square inside a %i x %i picture', (width, height) => {
  const { x, y, side } = cropBox(width, height)
  expect(side).toBeLessThan(Math.min(width, height))
  expect(x + side / 2).toBeCloseTo(width / 2)
  expect(y + side / 2).toBeCloseTo(height / 2)
})
