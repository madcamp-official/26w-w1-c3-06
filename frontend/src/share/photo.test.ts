import { expect, it } from 'vitest'
import { lines } from '../game/draw'
import { dialogueLines, jointCards } from './photo'

it('quotes the line and breaks long ones once without losing words', () => {
  expect(dialogueLines('사딸라!')).toEqual(['“사딸라!”'])
  for (const line of lines) {
    const rows = dialogueLines(line)
    expect(rows.length).toBeLessThanOrEqual(2)
    expect(rows.join(' ')).toBe(`“${line}”`)
  }
})

it.each([2, 3, 4])('lays out %i joint winners inside the curtains without overlap', count => {
  const cards = jointCards(count)
  expect(cards).toHaveLength(count)
  for (const [index, card] of cards.entries()) {
    expect(card.x).toBeGreaterThanOrEqual(130)
    expect(Math.round(card.x + card.w)).toBeLessThanOrEqual(950)
    for (const other of cards.slice(index + 1)) expect(other.x >= card.x + card.w || other.y >= card.y + card.h).toBe(true)
  }
})
