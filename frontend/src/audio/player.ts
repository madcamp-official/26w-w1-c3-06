import { MASTER_VOLUME, sounds, soundUrl, uniqueSoundFiles, type SoundName } from './sounds'

export const MAX_DECODE_WAIT_MS = 300

export interface PlayOptions {
  rate?: number
  delay?: number
}

interface AudioParamLike {
  value: number
  setValueAtTime?: (value: number, startTime: number) => unknown
}

export interface GainNodeLike {
  readonly gain: AudioParamLike
  connect(destination: unknown): unknown
  disconnect(): void
}

export interface BufferSourceLike {
  buffer: AudioBuffer | null
  readonly playbackRate: AudioParamLike
  onended: ((event: Event) => void) | null
  connect(destination: unknown): unknown
  disconnect(): void
  start(when?: number): void
  stop(when?: number): void
}

export interface AudioContextLike {
  readonly state: string
  readonly currentTime: number
  readonly destination: unknown
  resume(): Promise<void>
  createGain(): GainNodeLike
  createBufferSource(): BufferSourceLike
  decodeAudioData(audioData: ArrayBuffer): Promise<AudioBuffer>
}

export interface AudioEnvironment {
  createContext?: () => AudioContextLike | null
  fetch?: (url: string) => Promise<{ ok: boolean; arrayBuffer: () => Promise<ArrayBuffer> }>
  now?: () => number
  isHidden?: () => boolean
}

export interface AudioPlayer {
  unlock(): void
  play(name: SoundName, options?: PlayOptions): void
  stopAll(): void
  setRecording(active: boolean): void
  isRecording(): boolean
}

function defaultCreateContext(): AudioContextLike | null {
  if (typeof AudioContext === 'undefined') return null
  return new AudioContext()
}

function defaultFetch(url: string): Promise<{ ok: boolean; arrayBuffer: () => Promise<ArrayBuffer> }> {
  return globalThis.fetch(url)
}

function defaultIsHidden(): boolean {
  return typeof document !== 'undefined' && document.hidden
}

export function createAudioPlayer(env: AudioEnvironment = {}): AudioPlayer {
  const createContext = env.createContext ?? defaultCreateContext
  const load = env.fetch ?? (typeof globalThis.fetch === 'function' ? defaultFetch : null)
  const now = env.now ?? (() => performance.now())
  const isHidden = env.isHidden ?? defaultIsHidden

  let context: AudioContextLike | null = null
  let masterGain: GainNodeLike | null = null
  let unavailable = false
  let preloaded = false
  let recording = false
  let generation = 0

  const buffers = new Map<string, AudioBuffer>()
  const pendingDecodes = new Map<string, Promise<AudioBuffer | null>>()
  const activeSources = new Set<BufferSourceLike>()
  const pendingTimers = new Set<ReturnType<typeof setTimeout>>()

  function applyMasterGain(value: number) {
    if (!masterGain || !context) return
    try {
      masterGain.gain.value = value
      masterGain.gain.setValueAtTime?.(value, context.currentTime)
    } catch {
      // Ignore Web Audio parameter errors on torn-down contexts.
    }
  }

  function decodeFile(ctx: AudioContextLike, file: string): Promise<AudioBuffer | null> {
    const existing = pendingDecodes.get(file)
    if (existing) return existing
    if (!load) return Promise.resolve(null)

    const task = load(soundUrl(file))
      .then(response => (response.ok ? response.arrayBuffer() : null))
      .then(data => (data ? ctx.decodeAudioData(data) : null))
      .then(buffer => {
        if (buffer) buffers.set(file, buffer)
        return buffer
      })
      .catch(() => null)
      .finally(() => {
        pendingDecodes.delete(file)
      })

    pendingDecodes.set(file, task)
    return task
  }

  function preloadAll(ctx: AudioContextLike) {
    if (preloaded) return
    preloaded = true
    for (const file of uniqueSoundFiles) {
      void decodeFile(ctx, file)
    }
  }

  function unlock() {
    if (unavailable) return
    if (!context) {
      try {
        const created = createContext()
        if (!created) {
          unavailable = true
          return
        }
        const gain = created.createGain()
        gain.connect(created.destination)
        context = created
        masterGain = gain
        applyMasterGain(recording ? 0 : MASTER_VOLUME)
      } catch {
        unavailable = true
        return
      }
    }
    if (context.state === 'suspended') {
      void context.resume().catch(() => undefined)
    }
    preloadAll(context)
  }

  function startBuffer(buffer: AudioBuffer, volume: number, rate: number) {
    if (!context || !masterGain || recording || isHidden()) return
    try {
      if (context.state === 'suspended') {
        void context.resume().catch(() => undefined)
      }
      const source = context.createBufferSource()
      const gain = context.createGain()
      source.buffer = buffer
      source.playbackRate.value = rate
      gain.gain.value = volume
      source.connect(gain)
      gain.connect(masterGain)
      activeSources.add(source)
      source.onended = () => {
        activeSources.delete(source)
        try { source.disconnect() } catch { /* ignore */ }
        try { gain.disconnect() } catch { /* ignore */ }
      }
      source.start(0)
    } catch {
      // Audio playback must never break gameplay.
    }
  }

  function playNow(name: SoundName, rate: number) {
    if (!context || recording || isHidden()) return
    const spec = sounds[name]
    const ready = buffers.get(spec.file)
    if (ready) {
      startBuffer(ready, spec.volume, rate)
      return
    }
    const pending = pendingDecodes.get(spec.file) ?? decodeFile(context, spec.file)
    const requestedAt = now()
    const playGeneration = generation
    void pending.then(buffer => {
      if (!buffer || recording || isHidden() || playGeneration !== generation) return
      if (now() - requestedAt > MAX_DECODE_WAIT_MS) return
      startBuffer(buffer, spec.volume, rate)
    })
  }

  function play(name: SoundName, options: PlayOptions = {}) {
    if (!context || recording || isHidden()) return
    const rate = options.rate ?? 1
    const delay = options.delay ?? 0
    if (delay > 0) {
      const playGeneration = generation
      const timer = setTimeout(() => {
        pendingTimers.delete(timer)
        if (recording || isHidden() || playGeneration !== generation) return
        playNow(name, rate)
      }, delay)
      pendingTimers.add(timer)
      return
    }
    playNow(name, rate)
  }

  function stopAll() {
    generation += 1
    for (const timer of pendingTimers) clearTimeout(timer)
    pendingTimers.clear()
    for (const source of activeSources) {
      source.onended = null
      try { source.stop() } catch { /* already stopped */ }
      try { source.disconnect() } catch { /* ignore */ }
    }
    activeSources.clear()
  }

  function setRecording(active: boolean) {
    recording = active
    if (active) {
      stopAll()
      applyMasterGain(0)
    } else {
      applyMasterGain(MASTER_VOLUME)
    }
  }

  return {
    unlock,
    play,
    stopAll,
    setRecording,
    isRecording: () => recording,
  }
}

export const audio = createAudioPlayer()
