import { useEffect, useState } from 'react'

// Figma: 150ms to grab, then 350ms at the bottom before the lever springs back.
const pullMs = 150
const releaseMs = 500

export type LeverPosition = 'up' | 'pull' | 'down'

export function useLever(spinning: boolean): LeverPosition {
  const [position, setPosition] = useState<LeverPosition>('up')
  useEffect(() => {
    if (!spinning) return
    setPosition('pull')
    const down = window.setTimeout(() => setPosition('down'), pullMs)
    const up = window.setTimeout(() => setPosition('up'), releaseMs)
    return () => {
      clearTimeout(down)
      clearTimeout(up)
      setPosition('up')
    }
  }, [spinning])
  return position
}

/** Largest single-line size that keeps the dialogue inside the 600px window. */
export function dialogueSize(line: string): number {
  const ems = Array.from(line).reduce((sum, letter) => sum + (/[가-힣]/.test(letter) ? 0.93 : /\s/.test(letter) ? 0.25 : 0.56), 0)
  return Math.min(50, Math.floor(572 / ems))
}
