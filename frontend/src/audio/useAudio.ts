import { useEffect, useRef } from 'react'
import type { Game } from '../game/machine'
import { phaseCues, type AudioStage, type SoundCue } from './cues'
import { audio, type AudioPlayer } from './player'
import { isSoundName, type SoundName } from './sounds'

export type ResultScreen = 'result' | 'winner' | 'best' | 'share'

export interface ClickSound {
  readonly sound: SoundName
  readonly rate: number
}

export function resolveClickSound(target: EventTarget | null): ClickSound | null {
  if (!(target instanceof Element)) return null
  const control = target.closest('button, a[href], input[type=checkbox]')
  if (!control) return null
  if (control.matches(':disabled')) return null

  const declared = control.getAttribute('data-sound')
  if (declared === 'none') return null

  const isCheckbox = control instanceof HTMLInputElement && control.type === 'checkbox'
  const sound: SoundName = declared && isSoundName(declared)
    ? declared
    : isCheckbox
      ? 'check'
      : 'tap'

  const rawRate = control.getAttribute('data-sound-rate')
  const parsedRate = rawRate !== null ? Number(rawRate) : Number.NaN
  const rate = Number.isFinite(parsedRate) && parsedRate > 0
    ? parsedRate
    : sound === 'check' && isCheckbox
      ? (control.checked ? 1.15 : 0.85)
      : 1

  return { sound, rate }
}

export function scheduleCues(
  cues: readonly SoundCue[],
  player: AudioPlayer = audio,
  onFirstFire?: () => void,
): () => void {
  let fired = false
  const timers = cues.map(cue =>
    setTimeout(() => {
      if (!fired) {
        fired = true
        onFirstFire?.()
      }
      player.play(cue.sound, { rate: cue.rate })
    }, cue.at),
  )
  return () => {
    for (const timer of timers) clearTimeout(timer)
  }
}

export function scheduleSound(sound: SoundName, rate = 1, player: AudioPlayer = audio, delay = 0): () => void {
  return scheduleCues([{ at: Math.max(0, delay), sound, rate }], player)
}

export function useGlobalAudio(player: AudioPlayer = audio) {
  useEffect(() => {
    const onGesture = () => { player.unlock() }
    const onClick = (event: MouseEvent) => {
      const resolved = resolveClickSound(event.target)
      if (resolved) player.play(resolved.sound, { rate: resolved.rate })
    }
    const onCancel = (event: Event) => {
      if (event.target instanceof HTMLDialogElement && event.target.getAttribute('data-sound') !== 'none') {
        player.play('back')
      }
    }
    document.addEventListener('pointerdown', onGesture, { capture: true })
    document.addEventListener('keydown', onGesture, { capture: true })
    document.addEventListener('click', onClick, { capture: true })
    document.addEventListener('cancel', onCancel, { capture: true })
    return () => {
      document.removeEventListener('pointerdown', onGesture, { capture: true })
      document.removeEventListener('keydown', onGesture, { capture: true })
      document.removeEventListener('click', onClick, { capture: true })
      document.removeEventListener('cancel', onCancel, { capture: true })
    }
  }, [player])
}

export function usePhaseAudio(
  phase: Game['phase'],
  round: number,
  turn: number,
  resultScreen: ResultScreen,
  player: AudioPlayer = audio,
) {
  const playedResultScreens = useRef<Set<ResultScreen>>(new Set())
  const kind = phase.kind
  const since = 'since' in phase ? phase.since : null

  useEffect(() => {
    if (kind === 'result') {
      if (resultScreen === 'share' || playedResultScreens.current.has(resultScreen)) return
      const cues = phaseCues({ kind: resultScreen })
      if (!cues.length) return
      return scheduleCues(cues, player, () => {
        playedResultScreens.current.add(resultScreen)
      })
    }
    const stage: AudioStage = kind === 'intro' ? { kind, round } : kind === 'next' ? { kind, turn } : { kind }
    const cues = phaseCues(stage)
    if (!cues.length) return
    return scheduleCues(cues, player)
  }, [kind, player, resultScreen, round, since, turn])
}
