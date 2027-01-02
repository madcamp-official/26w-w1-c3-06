import { expect, it } from 'vitest'
import { drawNext, emptyHistory, type DrawHistory } from './deck'
import { exclusionGroups, lines } from './draw'
import { emotions } from './emotions'

function seeded(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296
    return seed / 4294967296
  }
}

function play(games: number, seed: number, start: DrawHistory = emptyHistory) {
  const random = seeded(seed)
  let history = start
  return Array.from({ length: games }, () => {
    const next = drawNext(history, random)
    history = next.history
    return next.draw
  })
}

it('uses every line once before any line returns', () => {
  for (let seed = 0; seed < 30; seed++) {
    const drawn = play(lines.length * 2, seed).map(draw => draw.line)
    expect(new Set(drawn.slice(0, lines.length)).size).toBe(lines.length)
    expect(new Set(drawn.slice(lines.length)).size).toBe(lines.length)
    expect(drawn[lines.length]).not.toBe(drawn[lines.length - 1])
  }
})

it('does not repeat an emotion until the unused ones cannot fill a game', () => {
  for (let seed = 0; seed < 50; seed++) {
    const draws = play(60, seed)
    const seen = new Set<number>()
    for (const { emotions: four } of draws) {
      const repeated = four.filter(({ id }) => seen.has(id))
      if (repeated.length) {
        // Nothing unused was still allowed next to the four that came up.
        const unused = emotions.filter(({ id }) => !seen.has(id) && !four.some(item => item.id === id))
        for (const { name } of unused) expect(exclusionGroups.some(group => group.includes(name) && four.some(item => group.includes(item.name)))).toBe(true)
        break
      }
      four.forEach(({ id }) => seen.add(id))
    }
    expect(seen.size).toBeGreaterThanOrEqual(48)
  }
})

it('keeps similar emotions apart and avoids the previous game across refills', () => {
  for (let seed = 0; seed < 50; seed++) {
    play(80, seed).forEach((draw, index, all) => {
      const names = draw.emotions.map(emotion => emotion.name)
      expect(new Set(names).size).toBe(4)
      for (const group of exclusionGroups) expect(names.filter(name => group.includes(name)).length).toBeLessThanOrEqual(1)
      const previous = all[index - 1]?.emotions.map(emotion => emotion.name) ?? []
      expect(names.filter(name => previous.includes(name))).toEqual([])
    })
  }
})

it('finishes a game when only conflicting emotions are left', () => {
  const sad = emotions.filter(({ name }) => ['슬픔', '오열', '절망'].includes(name)).map(({ id }) => id)
  const history = { lines: [], emotions: emotions.map(({ id }) => id).filter(id => !sad.includes(id)) }
  const { draw, history: next } = drawNext(history, seeded(1))
  expect(draw.emotions.filter(({ id }) => sad.includes(id))).toHaveLength(1)
  expect(next.emotions.length).toBeLessThanOrEqual(4)
})
