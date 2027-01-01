import { expect, it } from 'vitest'
import { lines } from '../game/draw'
import { dialogueLines } from './photo'

it('quotes the line and breaks long ones once without losing words', () => {
  expect(dialogueLines('사딸라!')).toEqual(['“사딸라!”'])
  for (const line of lines) {
    const rows = dialogueLines(line)
    expect(rows.length).toBeLessThanOrEqual(2)
    expect(rows.join(' ')).toBe(`“${line}”`)
  }
})
