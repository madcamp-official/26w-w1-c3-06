export const MASTER_VOLUME = 0.6

export interface SoundSpec {
  readonly file: string
  readonly volume: number
}

export const sounds = {
  tap: { file: 'select_002.wav', volume: 0.5 },
  back: { file: 'back_002.wav', volume: 0.6 },
  open: { file: 'maximize_008.wav', volume: 0.6 },
  go: { file: 'confirmation_001.wav', volume: 0.6 },
  check: { file: 'toggle_001.wav', volume: 0.6 },
  step: { file: 'pluck_001.wav', volume: 0.6 },
  tab: { file: 'toggle_004.wav', volume: 0.5 },
  success: { file: 'confirmation_002.wav', volume: 0.45 },
  fail: { file: 'error_004.wav', volume: 0.5 },

  cameraReady: { file: 'glass_001.wav', volume: 0.4 },
  cameraBlocked: { file: 'error_006.wav', volume: 0.5 },

  leverGrab: { file: 'switch_006.wav', volume: 0.6 },
  leverPull: { file: 'switch_005.wav', volume: 0.8 },
  leverRelease: { file: 'switch_002.wav', volume: 0.3 },
  reelTick: { file: 'tick_002.wav', volume: 0.35 },
  reelStop: { file: 'switch_003.wav', volume: 0.7 },

  drawn: { file: 'confirmation_004.wav', volume: 0.6 },
  countdown: { file: 'drop_003.wav', volume: 0.5 },
  startOpen: { file: 'maximize_006.wav', volume: 0.6 },
  startChime: { file: 'confirmation_001.wav', volume: 0.6 },
  roundIntro: { file: 'maximize_009.wav', volume: 0.45 },
  recordEnd: { file: 'toggle_002.wav', volume: 0.5 },
  retake: { file: 'error_006.wav', volume: 0.5 },
  review: { file: 'confirmation_002.wav', volume: 0.5 },

  result: { file: 'open_002.wav', volume: 0.4 },
  fanfare: { file: 'confirmation_001.wav', volume: 0.6 },
  fanfareSparkle: { file: 'glass_004.wav', volume: 0.4 },
  best: { file: 'glass_001.wav', volume: 0.35 },

  slateIn: { file: 'slate_swish.wav', volume: 0.45 },
  slateClap: { file: 'slate_clap.wav', volume: 0.8 },
  slateOut: { file: 'slate_swish.wav', volume: 0.35 },

  curtainDrop: { file: 'curtain_drop.wav', volume: 0.4 },
  curtainClose: { file: 'curtain_close.wav', volume: 0.55 },
  curtainMeet: { file: 'curtain_meet.wav', volume: 0.4 },
  curtainOpen: { file: 'curtain_open.wav', volume: 0.5 },
} as const satisfies Record<string, SoundSpec>

export type SoundName = keyof typeof sounds

export const uniqueSoundFiles: readonly string[] = [...new Set(Object.values(sounds).map(spec => spec.file))]

export function soundUrl(file: string): string {
  return `/sounds/${file}`
}

export function isSoundName(value: string): value is SoundName {
  return Object.hasOwn(sounds, value)
}
