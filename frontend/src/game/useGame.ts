import { useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react'
import { audio } from '../audio/player'
import { recordScene } from '../media/recording'
import { type RecordRepository, saveOnce } from '../services/records'
import type { ScoringService } from '../services/scoring'
import { finishGame } from './finish'
import { createGame, currentActor, deadline, gameReducer, type Actor } from './machine'
import { createTakeScorer } from './takes'

export function useGame(
  id: string,
  actors: readonly Actor[],
  stream: MediaStream | null,
  scoring: ScoringService,
  records: RecordRepository,
) {
  const [game, dispatch] = useReducer(gameReducer, { id, actors }, input => createGame(input.id, input.actors))
  const [now, setNow] = useState(() => performance.now())
  const [save] = useState(() => saveOnce(records))
  const [takes] = useState(() => createTakeScorer(scoring))
  const latest = useRef(game)
  useEffect(() => { latest.current = game }, [game])
  const camera = useRef(stream)
  const phase = game.phase
  const actor = currentActor(game)
  const { round, turn, draw, scenes } = game
  const [unreachable, setUnreachable] = useState(false)
  const end = deadline(phase)

  useEffect(() => { camera.current = stream }, [stream])

  const session = useRef<AbortController | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    session.current = controller
    return () => {
      // A finished game still scores and saves its takes after the players leave.
      if (latest.current.phase.kind !== 'result') controller.abort()
    }
  }, [])

  useEffect(() => {
    if (!draw || !scoring.begin) return
    let active = true
    void scoring.begin({ id, actors, line: draw.line, emotions: draw.emotions }).catch(() => { if (active) setUnreachable(true) })
    return () => { active = false }
  }, [actors, draw, id, scoring])

  useEffect(() => {
    if (end === null) return
    const update = () => setNow(performance.now())
    const display = window.setInterval(update, 75)
    let transition: number | undefined
    const advance = () => {
      const time = performance.now()
      if (time < end) {
        transition = window.setTimeout(advance, Math.ceil(end - time))
      } else {
        dispatch({ type: 'tick', now: time, wallTime: Date.now() })
      }
    }
    if (phase.kind !== 'record') advance()
    return () => {
      clearTimeout(transition)
      clearInterval(display)
    }
  }, [end, phase.kind])

  useLayoutEffect(() => {
    const recording = phase.kind === 'record'
    audio.setRecording(recording)
    return () => {
      if (recording) audio.setRecording(false)
    }
  }, [phase.kind])

  useEffect(() => {
    if (phase.kind !== 'record' || !draw || end === null) return
    const signal = session.current?.signal
    if (!signal) return
    audio.setRecording(true)
    let active = true
    const recorder = recordScene(camera.current)
    const transition = window.setTimeout(async () => {
      const { video, lengthMs } = await recorder.finish()
      if (!active || signal.aborted) return
      dispatch({ type: 'recorded', round, turn, video, lengthMs, now: performance.now() })
      if (!video) return
      const take = { gameId: id, actorId: actor.id, round, line: draw.line, emotion: draw.emotions[round] }
      const rating = await takes.rateInBackground({ ...take, video }, signal)
      if (!signal.aborted) dispatch({ type: 'rated', round, actorId: actor.id, rating })
    }, Math.max(0, Math.ceil(end - performance.now())))
    return () => {
      active = false
      clearTimeout(transition)
      recorder.cancel()
    }
  }, [actor.id, draw, end, id, phase.kind, round, takes, turn])

  // A camera that disappears during a take cannot give a usable recording.
  useEffect(() => {
    if (phase.kind === 'record' && !stream) dispatch({ type: 'interrupted' })
  }, [phase.kind, stream])

  function skipTake() {
    if (!draw || phase.kind !== 'retake') return
    dispatch({ type: 'skip', now: performance.now() })
    void scoring.missing?.({ gameId: id, actorId: actor.id, round, line: draw.line, emotion: draw.emotions[round] }).catch(() => undefined)
  }

  useEffect(() => {
    if (phase.kind === 'scoring') dispatch({ type: 'tick', now: performance.now(), wallTime: Date.now() })
  }, [phase.kind, scenes])

  // Runs once per attempt: score what is missing, then save. Leaving the screen does not stop it.
  useEffect(() => {
    if (phase.kind !== 'result' || phase.save !== 'pending') return
    let active = true
    void finishGame(latest.current, take => takes.rate(take), save, rated => { if (active) dispatch(rated) }).then(
      ok => { if (active) dispatch({ type: 'saved', ok }) },
      () => { if (active) dispatch({ type: 'saved', ok: false }) },
    )
    return () => { active = false }
  }, [phase, save, takes])

  const remaining = end === null ? 0 : Math.max(0, end - Math.max(now, 'since' in phase ? phase.since : now))
  return { game, dispatch, skipTake, unreachable, remaining, seconds: Math.max(1, Math.ceil(remaining / 1000)) }
}
