import { describe, expect, it } from 'vitest'
import { slateTransitionCues } from '../audio/cues'
import { duration, type Game } from '../game/machine'
import {
  CAMERA_SOUND_HOLD_MS,
  phaseTransitionStart,
  shouldTransitionPhase,
  SLATE_DURATION_MS,
  SLATE_SWAP_MS,
  slateFrameAt,
  cameraSoundDelay,
} from './schedule'

describe('shouldTransitionPhase', () => {
  it('returns true for start and rounds 1-4 review', () => {
    expect(shouldTransitionPhase({ kind: 'start', since: 1000 }, 0)).toBe(true)
    expect(shouldTransitionPhase({ kind: 'review', since: 2000 }, 0)).toBe(true)
    expect(shouldTransitionPhase({ kind: 'review', since: 2000 }, 1)).toBe(true)
    expect(shouldTransitionPhase({ kind: 'review', since: 2000 }, 2)).toBe(true)
    expect(shouldTransitionPhase({ kind: 'review', since: 2000 }, 3)).toBe(true)
  })

  it('returns false for out-of-range review rounds and all other phases', () => {
    expect(shouldTransitionPhase({ kind: 'review', since: 2000 }, -1)).toBe(false)
    expect(shouldTransitionPhase({ kind: 'review', since: 2000 }, 4)).toBe(false)

    const nonTransitionPhases: readonly Game['phase'][] = [
      { kind: 'draw' },
      { kind: 'spin', since: 0 },
      { kind: 'drawn', since: 0 },
      { kind: 'intro', since: 0 },
      { kind: 'record', since: 0, length: 5000 },
      { kind: 'next', since: 0 },
      { kind: 'retake' },
      { kind: 'scoring', since: 2000 },
      { kind: 'result', completedAt: 0, save: 'pending' },
    ]
    for (const phase of nonTransitionPhases) {
      expect(shouldTransitionPhase(phase, 0), phase.kind).toBe(false)
      expect(shouldTransitionPhase(phase, 2), phase.kind).toBe(false)
      expect(shouldTransitionPhase(phase, 3), phase.kind).toBe(false)
    }
  })
})

describe('phaseTransitionStart', () => {
  it('schedules start and rounds 1-4 review 400ms before the phase deadline', () => {
    expect(phaseTransitionStart({ kind: 'start', since: 1000 }, 0)).toBe(1000 + duration.start - SLATE_SWAP_MS)
    expect(phaseTransitionStart({ kind: 'review', since: 5000 }, 0)).toBe(5000 + duration.review - SLATE_SWAP_MS)
    expect(phaseTransitionStart({ kind: 'review', since: 5000 }, 1)).toBe(5000 + duration.review - SLATE_SWAP_MS)
    expect(phaseTransitionStart({ kind: 'review', since: 5000 }, 2)).toBe(5000 + duration.review - SLATE_SWAP_MS)
    expect(phaseTransitionStart({ kind: 'review', since: 5000 }, 3)).toBe(5000 + duration.review - SLATE_SWAP_MS)
  })

  it('returns null for out-of-range review rounds and non-transition phases', () => {
    expect(phaseTransitionStart({ kind: 'review', since: 5000 }, 4)).toBeNull()
    expect(phaseTransitionStart({ kind: 'intro', since: 5000 }, 0)).toBeNull()
    expect(phaseTransitionStart({ kind: 'draw' }, 0)).toBeNull()
    expect(phaseTransitionStart({ kind: 'result', completedAt: 5000, save: 'saved' }, 3)).toBeNull()
  })
})

describe('slateFrameAt', () => {
  it('maps elapsed milliseconds to 60fps frames clamped inside 0..66', () => {
    expect(slateFrameAt(-10)).toBe(0)
    expect(slateFrameAt(0)).toBe(0)
    expect(slateFrameAt(300)).toBe(18)
    expect(slateFrameAt(400)).toBe(24)
    expect(slateFrameAt(700)).toBe(42)
    expect(slateFrameAt(SLATE_DURATION_MS)).toBeLessThan(66)
    expect(slateFrameAt(SLATE_DURATION_MS + 500)).toBeLessThan(66)
  })
})

describe('cameraSoundDelay', () => {
  it('holds camera sounds until 750ms after transition start, and plays immediately afterwards', () => {
    expect(cameraSoundDelay(null, 1000)).toBe(0)
    expect(cameraSoundDelay(1000, 1420)).toBe(CAMERA_SOUND_HOLD_MS - 420)
    expect(cameraSoundDelay(1000, 1750)).toBe(0)
    expect(cameraSoundDelay(1000, 2100)).toBe(0)
  })
})

describe('slateTransitionCues', () => {
  it('defines three ordered transition cues at 0ms, 390ms, and 660ms', () => {
    expect(slateTransitionCues).toEqual([
      { at: 0, sound: 'slateIn', rate: 1 },
      { at: 390, sound: 'slateClap', rate: 1 },
      { at: 660, sound: 'slateOut', rate: 1.15 },
    ])
  })
})
