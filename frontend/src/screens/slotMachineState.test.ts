import { expect, it } from 'vitest'
import { lines } from '../game/draw'
import { dialogueSize } from './slotMachineState'

it('keeps every line readable on one row of the slot machine', () => {
  for (const line of lines) expect(dialogueSize(line), line).toBeGreaterThanOrEqual(28)
  expect(dialogueSize('사딸라!')).toBe(50)
  expect(dialogueSize('가'.repeat(40))).toBeLessThan(20)
})
