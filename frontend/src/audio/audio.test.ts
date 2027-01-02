import { afterEach, describe, expect, it, vi } from 'vitest'
import { drawGame } from '../game/draw'
import { createGame, deadline, duration, gameReducer } from '../game/machine'
import { curtainTransitionCues, phaseCues, slateTransitionCues } from './cues'
import {
  createAudioPlayer,
  MAX_DECODE_WAIT_MS,
  type AudioContextLike,
  type BufferSourceLike,
  type GainNodeLike,
} from './player'
import { MASTER_VOLUME, sounds, uniqueSoundFiles } from './sounds'
import { scheduleCues } from './useAudio'

interface StartedPlayback {
  file: string
  volume: number
  rate: number
  stopped: boolean
}

function createFakeAudioEnv(options: {
  initialHidden?: boolean
  decodeDelayMs?: number
  failFiles?: ReadonlySet<string>
} = {}) {
  let clock = 0
  let hidden = options.initialHidden ?? false
  let contextCount = 0
  let resumeCount = 0
  let masterGain: GainNodeLike | null = null
  const started: StartedPlayback[] = []
  const pendingResolvers = new Map<string, Array<() => void>>()
  const bufferToFile = new WeakMap<AudioBuffer, string>()

  const makeContext = (): AudioContextLike => {
    contextCount += 1
    let state = 'suspended'
    const ctx: AudioContextLike = {
      get state() { return state },
      currentTime: 0,
      destination: {},
      async resume() {
        resumeCount += 1
        state = 'running'
      },
      createGain() {
        const node: GainNodeLike = {
          gain: {
            value: 1,
            setValueAtTime(v: number) { this.value = v },
          },
          connect() { return node },
          disconnect() {},
        }
        if (!masterGain) masterGain = node
        return node
      },
      createBufferSource() {
        let gainNode: GainNodeLike | null = null
        let record: StartedPlayback | null = null
        const source: BufferSourceLike = {
          buffer: null,
          playbackRate: { value: 1 },
          onended: null,
          connect(dest: unknown) {
            gainNode = dest as GainNodeLike
            return dest
          },
          disconnect() {},
          start() {
            const file = source.buffer ? bufferToFile.get(source.buffer) ?? 'unknown' : 'unknown'
            record = {
              file,
              volume: gainNode?.gain.value ?? 1,
              rate: source.playbackRate.value,
              stopped: false,
            }
            started.push(record)
          },
          stop() {
            if (record) record.stopped = true
          },
        }
        return source
      },
      async decodeAudioData(data: ArrayBuffer) {
        const file = new TextDecoder().decode(data)
        const buffer = {} as AudioBuffer
        bufferToFile.set(buffer, file)
        if (options.decodeDelayMs === undefined) {
          return buffer
        }
        await new Promise<void>(resolvePromise => {
          const list = pendingResolvers.get(file) ?? []
          list.push(resolvePromise)
          pendingResolvers.set(file, list)
        })
        return buffer
      },
    }
    return ctx
  }

  const fakeFetch = async (url: string) => {
    const file = url.replace(/^\/sounds\//, '')
    if (options.failFiles?.has(file)) {
      return { ok: false, arrayBuffer: async () => new ArrayBuffer(0) }
    }
    const bytes = new TextEncoder().encode(file).buffer
    return { ok: true, arrayBuffer: async () => bytes }
  }

  const player = createAudioPlayer({
    createContext: makeContext,
    fetch: fakeFetch,
    now: () => clock,
    isHidden: () => hidden,
  })

  return {
    player,
    started,
    get contextCount() { return contextCount },
    get resumeCount() { return resumeCount },
    get masterVolume() { return masterGain?.gain.value },
    advanceClock(ms: number) { clock += ms },
    setHidden(value: boolean) { hidden = value },
    async finishDecode(file: string) {
      for (let i = 0; i < 20 && !pendingResolvers.has(file); i++) await Promise.resolve()
      const resolvers = pendingResolvers.get(file) ?? []
      pendingResolvers.delete(file)
      for (const done of resolvers) done()
      for (let i = 0; i < 20; i++) await Promise.resolve()
    },
    async flush() {
      for (let i = 0; i < 20; i++) await Promise.resolve()
    },
  }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('sound catalog', () => {
  const wavModules = import.meta.glob('../../public/sounds/*.wav')
  const licenseModules = import.meta.glob('../../public/sounds/LICENSE.txt')
  const wavFiles = Object.keys(wavModules).map(path => path.split('/').pop() ?? '').sort()

  it('has every catalog sound file and LICENSE.txt in public/sounds', () => {
    const onDisk = new Set(wavFiles)
    for (const file of uniqueSoundFiles) {
      expect(onDisk.has(file), `missing ${file}`).toBe(true)
    }
    expect(Object.keys(licenseModules)).toHaveLength(1)
  })

  it('uses every WAV file present in public/sounds', () => {
    expect([...uniqueSoundFiles].sort()).toEqual(wavFiles)
  })
})

describe('phaseCues', () => {
  it('returns no cues for record, draw, and share', () => {
    expect(phaseCues({ kind: 'record' })).toEqual([])
    expect(phaseCues({ kind: 'draw' })).toEqual([])
    expect(phaseCues({ kind: 'share' })).toEqual([])
  })

  it('counts down only on the screen right before recording', () => {
    expect(phaseCues({ kind: 'intro', round: 0 }).some(item => item.sound === 'countdown')).toBe(false)
    expect(phaseCues({ kind: 'next', turn: 0 }).some(item => item.sound === 'recordEnd')).toBe(false)

    const next = phaseCues({ kind: 'next', turn: 1 })
    expect(next[0]).toEqual({ at: 0, sound: 'recordEnd', rate: 1 })
    expect(next[next.length - 2]).toEqual({ at: duration.next - 1000, sound: 'countdown', rate: 1 })
    expect(next[next.length - 1]).toEqual({ at: duration.next - 500, sound: 'countdown', rate: 1.5 })
  })

  it('raises intro playback rate across the four rounds at 350ms', () => {
    expect([0, 1, 2, 3].map(round => phaseCues({ kind: 'intro', round })[0])).toEqual([
      { at: 350, sound: 'roundIntro', rate: 1 },
      { at: 350, sound: 'roundIntro', rate: 1.06 },
      { at: 350, sound: 'roundIntro', rate: 1.12 },
      { at: 350, sound: 'roundIntro', rate: 1.19 },
    ])
  })

  it('defines slate and curtain transition sound cues and sound specs', () => {
    expect(slateTransitionCues).toEqual([
      { at: 0, sound: 'slateIn', rate: 1 },
      { at: 390, sound: 'slateClap', rate: 1 },
      { at: 660, sound: 'slateOut', rate: 1.15 },
    ])
    expect(sounds.slateIn).toEqual({ file: 'slate_swish.wav', volume: 0.45 })
    expect(sounds.slateClap).toEqual({ file: 'slate_clap.wav', volume: 0.8 })
    expect(sounds.slateOut).toEqual({ file: 'slate_swish.wav', volume: 0.35 })

    expect(curtainTransitionCues).toEqual([
      { at: 0, sound: 'curtainDrop', rate: 1 },
      { at: 450, sound: 'curtainClose', rate: 1 },
      { at: 820, sound: 'curtainMeet', rate: 1 },
      { at: 1040, sound: 'curtainOpen', rate: 1 },
    ])
    expect(sounds.curtainDrop).toEqual({ file: 'curtain_drop.wav', volume: 0.4 })
    expect(sounds.curtainClose).toEqual({ file: 'curtain_close.wav', volume: 0.55 })
    expect(sounds.curtainMeet).toEqual({ file: 'curtain_meet.wav', volume: 0.4 })
    expect(sounds.curtainOpen).toEqual({ file: 'curtain_open.wav', volume: 0.5 })
  })

  it('computes drawn 3-2-1 countdown from duration.drawn', () => {
    expect(phaseCues({ kind: 'drawn' })).toEqual([
      { at: 0, sound: 'drawn', rate: 1 },
      { at: duration.drawn - 3000, sound: 'countdown', rate: 1 },
      { at: duration.drawn - 2000, sound: 'countdown', rate: 1 },
      { at: duration.drawn - 1000, sound: 'countdown', rate: 1 },
    ])
  })

  it('schedules spin lever, ticks, and rising reel stops', () => {
    const spin = phaseCues({ kind: 'spin' })
    expect(spin.filter(item => item.sound === 'reelTick').map(item => item.at)).toEqual([
      190, 269, 349, 431, 519, 618, 732, 872, 1054, 1314,
    ])
    expect(spin.filter(item => item.sound === 'reelStop')).toEqual([
      { at: 1640, sound: 'reelStop', rate: 1 },
      { at: 1860, sound: 'reelStop', rate: 1.122 },
      { at: 2080, sound: 'reelStop', rate: 1.26 },
      { at: 2300, sound: 'reelStop', rate: 1.498 },
    ])
  })

  it('schedules retake with error_006 at 0ms, volume 0.5, rate 1', () => {
    expect(phaseCues({ kind: 'retake' })).toEqual([{ at: 0, sound: 'retake', rate: 1 }])
    expect(sounds.retake).toEqual({ file: 'error_006.wav', volume: 0.5 })
  })

  it('schedules start, scoring, review, result, winner fanfare, and best', () => {
    expect(phaseCues({ kind: 'start' })).toEqual([
      { at: 0, sound: 'startOpen', rate: 1 },
      { at: 200, sound: 'startChime', rate: 1 },
    ])
    expect(phaseCues({ kind: 'scoring' })).toEqual([{ at: 0, sound: 'recordEnd', rate: 1 }])
    expect(phaseCues({ kind: 'review' })).toEqual([{ at: 0, sound: 'review', rate: 1 }])
    expect(phaseCues({ kind: 'result' })).toEqual([{ at: 500, sound: 'result', rate: 1 }])
    expect(phaseCues({ kind: 'winner' })).toEqual([
      { at: 0, sound: 'fanfare', rate: 1 },
      { at: 140, sound: 'fanfare', rate: 1.26 },
      { at: 280, sound: 'fanfare', rate: 1.498 },
      { at: 420, sound: 'fanfare', rate: 2 },
      { at: 420, sound: 'fanfareSparkle', rate: 1 },
    ])
    expect(phaseCues({ kind: 'best' })).toEqual([{ at: 0, sound: 'best', rate: 1 }])
  })
})

describe('createAudioPlayer', () => {
  it('creates one AudioContext on unlock, sets master volume to 0.6, and plays with sound volume and rate', async () => {
    const env = createFakeAudioEnv()
    env.player.unlock()
    env.player.unlock()
    await env.flush()

    expect(env.contextCount).toBe(1)
    expect(env.resumeCount).toBe(1)
    expect(env.masterVolume).toBe(MASTER_VOLUME)

    env.player.play('step', { rate: 1.15 })
    expect(env.started).toEqual([
      { file: sounds.step.file, volume: sounds.step.volume, rate: 1.15, stopped: false },
    ])
  })

  it('blocks playback during recording and stops active and delayed sounds on setRecording(true) and stopAll()', async () => {
    vi.useFakeTimers()
    const env = createFakeAudioEnv()
    env.player.unlock()
    await env.flush()

    env.player.play('drawn')
    env.player.play('countdown', { delay: 100 })
    expect(env.started).toHaveLength(1)

    env.player.setRecording(true)
    expect(env.started[0].stopped).toBe(true)
    expect(env.masterVolume).toBe(0)

    env.player.play('tap')
    vi.advanceTimersByTime(500)
    expect(env.started).toHaveLength(1)

    env.player.setRecording(false)
    expect(env.masterVolume).toBe(MASTER_VOLUME)
    env.player.play('recordEnd')
    expect(env.started).toHaveLength(2)
    expect(env.started[1].file).toBe(sounds.recordEnd.file)

    env.player.play('fanfare', { delay: 140 })
    env.player.stopAll()
    expect(env.started[1].stopped).toBe(true)
    vi.advanceTimersByTime(300)
    expect(env.started).toHaveLength(2)
  })

  it('plays pending first-click audio if decoded within 300ms and drops it after 300ms', async () => {
    const env = createFakeAudioEnv({ decodeDelayMs: 100 })
    env.player.unlock()
    await Promise.resolve()

    env.player.play('open')
    env.advanceClock(MAX_DECODE_WAIT_MS)
    await env.finishDecode(sounds.open.file)
    expect(env.started).toHaveLength(1)
    expect(env.started[0].file).toBe(sounds.open.file)

    env.player.play('back')
    env.advanceClock(MAX_DECODE_WAIT_MS + 1)
    await env.finishDecode(sounds.back.file)
    expect(env.started).toHaveLength(1)
  })

  it('drops pending decoded sounds if recording starts before decode completes', async () => {
    const env = createFakeAudioEnv({ decodeDelayMs: 50 })
    env.player.unlock()
    await Promise.resolve()

    env.player.play('open')
    env.player.setRecording(true)
    await env.finishDecode(sounds.open.file)
    expect(env.started).toHaveLength(0)
  })

  it('skips playback when document is hidden', async () => {
    const env = createFakeAudioEnv({ initialHidden: true })
    env.player.unlock()
    await env.flush()

    env.player.play('tap')
    expect(env.started).toHaveLength(0)

    env.setHidden(false)
    env.player.play('tap')
    expect(env.started).toHaveLength(1)
  })

  it('does not throw when AudioContext is unavailable or sound loading fails', async () => {
    const noAudio = createAudioPlayer({ createContext: () => null })
    expect(() => {
      noAudio.unlock()
      noAudio.play('tap')
      noAudio.setRecording(true)
      noAudio.stopAll()
      noAudio.setRecording(false)
    }).not.toThrow()

    const failingFetch = createFakeAudioEnv({ failFiles: new Set([sounds.tap.file]) })
    failingFetch.player.unlock()
    await failingFetch.flush()
    expect(() => failingFetch.player.play('tap')).not.toThrow()
    expect(failingFetch.started).toHaveLength(0)
  })
})

describe('scheduleCues', () => {
  it('cancels mount-1 cues cleanly under StrictMode double invocation so each cue plays once', async () => {
    vi.useFakeTimers()
    const env = createFakeAudioEnv()
    env.player.unlock()
    await env.flush()

    const cues = phaseCues({ kind: 'winner' })
    const playedScreens = new Set<string>()
    const cancelFirstMount = scheduleCues(cues, env.player, () => playedScreens.add('winner'))
    cancelFirstMount()
    expect(playedScreens.has('winner')).toBe(false)

    const cancelSecondMount = scheduleCues(cues, env.player, () => playedScreens.add('winner'))
    vi.advanceTimersByTime(500)
    expect(playedScreens.has('winner')).toBe(true)
    expect(env.started.map(item => [item.file, item.rate])).toEqual([
      [sounds.fanfare.file, 1],
      [sounds.fanfare.file, 1.26],
      [sounds.fanfare.file, 1.498],
      [sounds.fanfare.file, 2],
      [sounds.fanfareSparkle.file, 1],
    ])
    cancelSecondMount()
  })

  it('unblocks playback when record transitions to retake so the retake cue plays once', async () => {
    vi.useFakeTimers()
    const env = createFakeAudioEnv()
    env.player.unlock()
    await env.flush()

    let game = createGame('g1', [{ id: 'a', name: '수빈' }, { id: 'b', name: '정우' }])
    game = gameReducer(game, { type: 'draw', draw: drawGame(() => 0), now: 0 })
    for (let i = 0; i < 5; i++) {
      game = gameReducer(game, { type: 'tick', now: deadline(game.phase) ?? 0, wallTime: 0 })
    }
    expect(game.phase.kind).toBe('record')

    env.player.setRecording(game.phase.kind === 'record')
    expect(env.player.isRecording()).toBe(true)
    env.player.play('tap')
    expect(env.started).toHaveLength(0)

    game = gameReducer(game, { type: 'interrupted' })
    expect(game.phase.kind).toBe('retake')

    env.player.setRecording(game.phase.kind === 'record')
    expect(env.player.isRecording()).toBe(false)
    const cancel = scheduleCues(phaseCues({ kind: 'retake' }), env.player)
    vi.advanceTimersByTime(10)
    expect(env.started).toEqual([
      { file: 'error_006.wav', volume: 0.5, rate: 1, stopped: false },
    ])
    cancel()

    game = gameReducer(game, { type: 'retake', now: 20000 })
    expect(game.phase.kind).toBe('next')
    game = gameReducer(game, { type: 'tick', now: deadline(game.phase) ?? 22000, wallTime: 0 })
    expect(game.phase.kind).toBe('record')
    env.player.setRecording(game.phase.kind === 'record')
    expect(env.player.isRecording()).toBe(true)
    env.player.play('tap')
    expect(env.started).toHaveLength(1)
  })
})
