import { curtainTransitionCues, slateTransitionCues, type SoundCue } from '../audio/cues'
import { deadline, type Game } from '../game/machine'

export type TransitionKind = 'slate' | 'curtain'

export interface TransitionSpec {
  readonly kind: TransitionKind
  readonly fps: number
  readonly frames: number
  readonly durationMs: number
  readonly swapMs: number
  readonly cues: readonly SoundCue[]
}

export const TRANSITIONS: Readonly<Record<TransitionKind, TransitionSpec>> = {
  slate: {
    kind: 'slate',
    fps: 60,
    frames: 66,
    durationMs: 1100,
    swapMs: 400,
    cues: slateTransitionCues,
  },
  curtain: {
    kind: 'curtain',
    fps: 60,
    frames: 108,
    durationMs: 1800,
    swapMs: 900,
    cues: curtainTransitionCues,
  },
}

export const CAMERA_SOUND_HOLD_MS = 750

export interface ScheduledPhaseTransition {
  readonly kind: TransitionKind
  readonly startAt: number
}

export function phaseTransitionKind(phase: Game['phase'], round: number): TransitionKind | null {
  if (phase.kind === 'start') return 'slate'
  if (phase.kind === 'review') {
    if (round >= 0 && round < 3) return 'slate'
    if (round === 3) return 'curtain'
  }
  return null
}

export function phaseTransition(phase: Game['phase'], round: number): ScheduledPhaseTransition | null {
  const kind = phaseTransitionKind(phase, round)
  if (!kind) return null
  const end = deadline(phase)
  if (end === null) return null
  return { kind, startAt: end - TRANSITIONS[kind].swapMs }
}

export function transitionFrameAt(kind: TransitionKind, elapsedMs: number): number {
  if (elapsedMs <= 0) return 0
  const { fps, frames } = TRANSITIONS[kind]
  return Math.min((elapsedMs / 1000) * fps, frames - 0.001)
}

export function cameraSoundDelay(transitionStartedAt: number | null, now: number): number {
  if (transitionStartedAt === null) return 0
  return Math.max(0, transitionStartedAt + CAMERA_SOUND_HOLD_MS - now)
}
