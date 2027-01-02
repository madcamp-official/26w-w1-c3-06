import { describe, expect, it } from 'vitest'
import { curtainTransitionCues, slateTransitionCues } from '../audio/cues'
import { duration, type Game } from '../game/machine'
import {
  CAMERA_SOUND_HOLD_MS,
  cameraSoundDelay,
  phaseTransition,
  phaseTransitionKind,
  transitionFrameAt,
  TRANSITIONS,
} from './schedule'

describe('phaseTransitionKind', () => {
  it('returns slate for start and rounds 1-3 review, and curtain for round 4 review', () => {
    expect(phaseTransitionKind({ kind: 'start', since: 1000 }, 0)).toBe('slate')
    expect(phaseTransitionKind({ kind: 'review', since: 2000 }, 0)).toBe('slate')
    expect(phaseTransitionKind({ kind: 'review', since: 2000 }, 1)).toBe('slate')
    expect(phaseTransitionKind({ kind: 'review', since: 2000 }, 2)).toBe('slate')
    expect(phaseTransitionKind({ kind: 'review', since: 2000 }, 3)).toBe('curtain')
  })

  it('returns null for out-of-range review rounds and all other phases', () => {
    expect(phaseTransitionKind({ kind: 'review', since: 2000 }, -1)).toBeNull()
    expect(phaseTransitionKind({ kind: 'review', since: 2000 }, 4)).toBeNull()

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
      expect(phaseTransitionKind(phase, 0), phase.kind).toBeNull()
      expect(phaseTransitionKind(phase, 2), phase.kind).toBeNull()
      expect(phaseTransitionKind(phase, 3), phase.kind).toBeNull()
    }
  })
})

describe('phaseTransition', () => {
  it('schedules slate 400ms before start and rounds 1-3 review deadlines, and curtain 900ms before round 4 review deadline', () => {
    expect(phaseTransition({ kind: 'start', since: 1000 }, 0)).toEqual({
      kind: 'slate',
      startAt: 1000 + duration.start - TRANSITIONS.slate.swapMs,
    })
    expect(phaseTransition({ kind: 'review', since: 5000 }, 0)).toEqual({
      kind: 'slate',
      startAt: 5000 + duration.review - TRANSITIONS.slate.swapMs,
    })
    expect(phaseTransition({ kind: 'review', since: 5000 }, 1)).toEqual({
      kind: 'slate',
      startAt: 5000 + duration.review - TRANSITIONS.slate.swapMs,
    })
    expect(phaseTransition({ kind: 'review', since: 5000 }, 2)).toEqual({
      kind: 'slate',
      startAt: 5000 + duration.review - TRANSITIONS.slate.swapMs,
    })
    expect(phaseTransition({ kind: 'review', since: 5000 }, 3)).toEqual({
      kind: 'curtain',
      startAt: 5000 + duration.review - TRANSITIONS.curtain.swapMs,
    })
  })

  it('returns null for out-of-range review rounds and non-transition phases', () => {
    expect(phaseTransition({ kind: 'review', since: 5000 }, 4)).toBeNull()
    expect(phaseTransition({ kind: 'intro', since: 5000 }, 0)).toBeNull()
    expect(phaseTransition({ kind: 'draw' }, 0)).toBeNull()
    expect(phaseTransition({ kind: 'result', completedAt: 5000, save: 'saved' }, 3)).toBeNull()
  })
})

describe('transitionFrameAt', () => {
  it('maps elapsed milliseconds to 60fps frames clamped inside 0..frames for slate and curtain', () => {
    expect(transitionFrameAt('slate', -10)).toBe(0)
    expect(transitionFrameAt('slate', 0)).toBe(0)
    expect(transitionFrameAt('slate', 300)).toBe(18)
    expect(transitionFrameAt('slate', 400)).toBe(24)
    expect(transitionFrameAt('slate', 700)).toBe(42)
    expect(transitionFrameAt('slate', TRANSITIONS.slate.durationMs)).toBeLessThan(66)
    expect(transitionFrameAt('slate', TRANSITIONS.slate.durationMs + 500)).toBeLessThan(66)

    expect(transitionFrameAt('curtain', -10)).toBe(0)
    expect(transitionFrameAt('curtain', 0)).toBe(0)
    expect(transitionFrameAt('curtain', 900)).toBe(54)
    expect(transitionFrameAt('curtain', TRANSITIONS.curtain.durationMs)).toBeLessThan(108)
    expect(transitionFrameAt('curtain', TRANSITIONS.curtain.durationMs + 500)).toBeLessThan(108)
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

describe('transition specs and cues', () => {
  it('defines slate (1100ms, swap 400ms) and curtain (1800ms, swap 900ms) with ordered cues', () => {
    expect(TRANSITIONS.slate).toEqual({
      kind: 'slate',
      fps: 60,
      frames: 66,
      durationMs: 1100,
      swapMs: 400,
      cues: slateTransitionCues,
    })
    expect(TRANSITIONS.curtain).toEqual({
      kind: 'curtain',
      fps: 60,
      frames: 108,
      durationMs: 1800,
      swapMs: 900,
      cues: curtainTransitionCues,
    })
    expect(slateTransitionCues).toEqual([
      { at: 0, sound: 'slateIn', rate: 1 },
      { at: 390, sound: 'slateClap', rate: 1 },
      { at: 660, sound: 'slateOut', rate: 1.15 },
    ])
    expect(curtainTransitionCues).toEqual([
      { at: 0, sound: 'curtainDrop', rate: 1 },
      { at: 450, sound: 'curtainClose', rate: 1 },
      { at: 820, sound: 'curtainMeet', rate: 1 },
      { at: 1040, sound: 'curtainOpen', rate: 1 },
    ])
  })
})
