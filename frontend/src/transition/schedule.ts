import { deadline, type Game } from '../game/machine'

export const SLATE_FPS = 60
export const SLATE_FRAMES = 66
export const SLATE_DURATION_MS = 1100
export const SLATE_SWAP_MS = 400
export const CAMERA_SOUND_HOLD_MS = 750

export function shouldTransitionPhase(phase: Game['phase'], round: number): boolean {
  if (phase.kind === 'start') return true
  if (phase.kind === 'review') return round >= 0 && round <= 3
  return false
}

export function phaseTransitionStart(phase: Game['phase'], round: number): number | null {
  if (!shouldTransitionPhase(phase, round)) return null
  const end = deadline(phase)
  if (end === null) return null
  return end - SLATE_SWAP_MS
}

export function slateFrameAt(elapsedMs: number): number {
  if (elapsedMs <= 0) return 0
  return Math.min((elapsedMs / 1000) * SLATE_FPS, SLATE_FRAMES - 0.001)
}

export function cameraSoundDelay(transitionStartedAt: number | null, now: number): number {
  if (transitionStartedAt === null) return 0
  return Math.max(0, transitionStartedAt + CAMERA_SOUND_HOLD_MS - now)
}
