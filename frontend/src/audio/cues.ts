import { duration } from '../game/machine'
import type { SoundName } from './sounds'

export interface SoundCue {
  readonly at: number
  readonly sound: SoundName
  readonly rate: number
}

export type AudioStage =
  | { readonly kind: 'draw' | 'spin' | 'drawn' | 'start' | 'record' | 'retake' | 'scoring' | 'review' | 'result' | 'winner' | 'best' | 'share' }
  | { readonly kind: 'intro'; readonly round: number }
  | { readonly kind: 'next'; readonly turn: number }

const reelTickTimes = [190, 269, 349, 431, 519, 618, 732, 872, 1054, 1314] as const

const reelStopCues: readonly SoundCue[] = [
  { at: 1640, sound: 'reelStop', rate: 1 },
  { at: 1860, sound: 'reelStop', rate: 1.122 },
  { at: 2080, sound: 'reelStop', rate: 1.26 },
  { at: 2300, sound: 'reelStop', rate: 1.498 },
]

const spinCues: readonly SoundCue[] = [
  cue(0, 'leverGrab'),
  cue(150, 'leverPull'),
  cue(500, 'leverRelease'),
  ...reelTickTimes.map(at => cue(at, 'reelTick')),
  ...reelStopCues,
].sort((a, b) => a.at - b.at)

const roundIntroRates = [1, 1.06, 1.12, 1.19] as const

export const slateTransitionCues: readonly SoundCue[] = [
  cue(0, 'slateIn', 1),
  cue(390, 'slateClap', 1),
  cue(660, 'slateOut', 1.15),
]

export const curtainTransitionCues: readonly SoundCue[] = [
  cue(0, 'curtainDrop', 1),
  cue(450, 'curtainClose', 1),
  cue(820, 'curtainMeet', 1),
  cue(1040, 'curtainOpen', 1),
]

function cue(at: number, sound: SoundName, rate = 1): SoundCue {
  return { at, sound, rate }
}

function preRecordCues(phaseDuration: number): readonly SoundCue[] {
  return [
    cue(phaseDuration - 1000, 'countdown', 1),
    cue(phaseDuration - 500, 'countdown', 1.5),
  ]
}

export function phaseCues(stage: AudioStage): readonly SoundCue[] {
  switch (stage.kind) {
    case 'draw':
    case 'record':
    case 'share':
      return []
    case 'spin':
      return spinCues
    case 'drawn':
      return [
        cue(0, 'drawn'),
        ...[3, 2, 1]
          .map(secondsLeft => cue(duration.drawn - secondsLeft * 1000, 'countdown', 1))
          .filter(item => item.at >= 0),
      ]
    case 'start':
      return [
        cue(0, 'startOpen'),
        cue(200, 'startChime'),
      ]
    case 'intro': {
      const rateIndex = Math.max(0, Math.min(stage.round, roundIntroRates.length - 1))
      return [cue(350, 'roundIntro', roundIntroRates[rateIndex])]
    }
    case 'next':
      return [
        // Nobody has been filmed yet before the first turn.
        ...(stage.turn > 0 ? [cue(0, 'recordEnd')] : []),
        ...preRecordCues(duration.next),
      ]
    case 'retake':
      return [cue(0, 'retake')]
    case 'scoring':
      return [cue(0, 'recordEnd')]
    case 'review':
      return [cue(0, 'review')]
    case 'result':
      return [cue(500, 'result')]
    case 'winner':
      return [
        cue(0, 'fanfare', 1),
        cue(140, 'fanfare', 1.26),
        cue(280, 'fanfare', 1.498),
        cue(420, 'fanfare', 2),
        cue(420, 'fanfareSparkle', 1),
      ]
    case 'best':
      return [cue(0, 'best')]
    default: {
      const exhaustive: never = stage
      return exhaustive
    }
  }
}
