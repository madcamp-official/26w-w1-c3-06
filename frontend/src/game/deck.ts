import { exclusionGroups, lines, type Draw } from './draw'
import { emotions, type Emotion } from './emotions'

/** What has come up since the lists were last refilled, oldest first. */
export interface DrawHistory {
  lines: readonly string[]
  emotions: readonly number[]
}

export const emptyHistory: DrawHistory = { lines: [], emotions: [] }

const pickFrom = <T>(items: readonly T[], random: () => number) => items[Math.floor(random() * items.length)]

const compatible = (picked: readonly Emotion[]) => (candidate: Emotion) => picked.every(({ name }) =>
  name !== candidate.name && !exclusionGroups.some(group => group.includes(name) && group.includes(candidate.name)))

/** Draws only unused entries, and refills a list once it cannot supply the next game. */
export function drawNext(history: DrawHistory, random: () => number = Math.random): { draw: Draw; history: DrawHistory } {
  let usedLines = history.lines
  let freshLines = lines.filter(line => !usedLines.includes(line))
  if (!freshLines.length) {
    const last = usedLines.at(-1)
    usedLines = []
    freshLines = lines.filter(line => line !== last)
  }
  const line = pickFrom(freshLines, random)

  let usedEmotions = history.emotions
  let skipped: readonly number[] = []
  const picked: Emotion[] = []
  const unused = () => emotions.filter(({ id }) => !usedEmotions.includes(id) && !skipped.includes(id)).filter(compatible(picked))
  while (picked.length < 4) {
    let fresh = unused()
    if (!fresh.length) {
      // The leftovers went first. The rest comes from a full list, without the previous game.
      skipped = history.emotions.slice(-4)
      usedEmotions = picked.map(({ id }) => id)
      fresh = unused()
    }
    const emotion = pickFrom(fresh, random)
    picked.push(emotion)
    usedEmotions = [...usedEmotions, emotion.id]
  }

  const [first, second, third, fourth] = picked
  return {
    draw: { line, emotions: [first, second, third, fourth] },
    history: { lines: [...usedLines, line], emotions: usedEmotions },
  }
}

const storageKey = 'actor-party-draws'
let memory = emptyHistory

function remembered(): DrawHistory {
  try {
    const saved = JSON.parse(window.localStorage.getItem(storageKey) ?? 'null') as Partial<DrawHistory> | null
    if (!Array.isArray(saved?.lines) || !Array.isArray(saved.emotions)) return memory
    // Entries that later left the catalog must not count.
    return {
      lines: saved.lines.filter(line => (lines as readonly string[]).includes(line)),
      emotions: saved.emotions.filter(id => emotions.some(emotion => emotion.id === id)),
    }
  } catch {
    return memory
  }
}

/** The next draw on this computer. Progress through the lists survives a reload. */
export function dealGame(): Draw {
  const { draw, history } = drawNext(remembered())
  memory = history
  try { window.localStorage.setItem(storageKey, JSON.stringify(history)) } catch { /* Keep it in memory. */ }
  return draw
}
