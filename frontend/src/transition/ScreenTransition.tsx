import { createContext, useCallback, useContext, useEffect, useMemo, useRef, type ReactNode } from 'react'
import type { AnimationItem } from 'lottie-web/build/player/lottie_light'
import type { SoundCue } from '../audio/cues'
import { audio } from '../audio/player'
import { getLoadedTransitionAssets, prefersReducedMotion } from './loader'
import { cameraSoundDelay, transitionFrameAt, TRANSITIONS, type TransitionKind } from './schedule'
import styles from './ScreenTransition.module.css'

export interface TransitionRunOptions {
  startedAt?: number
  onSwap?: () => void
  onEnd?: () => void
}

export interface TransitionHandle {
  cancel(): void
}

export interface ScreenTransitionController {
  start(kind: TransitionKind, options?: TransitionRunOptions): TransitionHandle
  scheduleAt(kind: TransitionKind, startAt: number): () => void
  cancel(): void
  getCameraSoundDelay(): number
}

interface ActiveTransition {
  readonly kind: TransitionKind
  readonly startedAt: number
  rafId: number | null
  swapTimer: number | null
  endTimer: number | null
  cancelAudio: (() => void) | null
  swapped: boolean
  onEnd?: () => void
}

const MAX_STALE_CUE_MS = 150

const noopHandle: TransitionHandle = { cancel() {} }

const defaultController: ScreenTransitionController = {
  start(_kind, options) {
    options?.onSwap?.()
    options?.onEnd?.()
    return noopHandle
  },
  scheduleAt() {
    return () => {}
  },
  cancel() {},
  getCameraSoundDelay() {
    return 0
  },
}

const ScreenTransitionContext = createContext<ScreenTransitionController>(defaultController)

function isPopoverOpen(element: HTMLElement): boolean {
  try {
    return element.matches(':popover-open')
  } catch {
    return false
  }
}

function showOverlay(element: HTMLElement, kind: TransitionKind) {
  element.dataset.active = 'true'
  element.dataset.kind = kind
  if (typeof element.showPopover === 'function') {
    try {
      if (!isPopoverOpen(element)) element.showPopover()
    } catch {
      // Fallback to position: fixed when Popover API is unavailable.
    }
  }
}

function hideOverlay(element: HTMLElement | null) {
  if (!element) return
  if (typeof element.hidePopover === 'function') {
    try {
      if (isPopoverOpen(element)) element.hidePopover()
    } catch {
      // Ignore if already closed or unsupported.
    }
  }
  delete element.dataset.active
  delete element.dataset.kind
}

function cloneAnimationData(data: Record<string, unknown>): Record<string, unknown> {
  if (typeof structuredClone === 'function') return structuredClone(data)
  return JSON.parse(JSON.stringify(data)) as Record<string, unknown>
}

function scheduleTransitionAudio(cues: readonly SoundCue[], startedAt: number, now: number): () => void {
  const timers = new Set<number>()
  let cancelled = false

  for (const cue of cues) {
    const target = startedAt + cue.at
    const remaining = target - now
    if (remaining <= -MAX_STALE_CUE_MS) continue
    if (remaining <= 0) {
      audio.play(cue.sound, { rate: cue.rate })
      continue
    }
    const schedule = () => {
      if (cancelled) return
      const wait = target - performance.now()
      if (wait > 0) {
        const next = window.setTimeout(() => {
          timers.delete(next)
          schedule()
        }, Math.ceil(wait))
        timers.add(next)
        return
      }
      audio.play(cue.sound, { rate: cue.rate })
    }
    const timer = window.setTimeout(() => {
      timers.delete(timer)
      schedule()
    }, Math.ceil(remaining))
    timers.add(timer)
  }

  return () => {
    cancelled = true
    for (const timer of timers) clearTimeout(timer)
    timers.clear()
  }
}

export function ScreenTransitionProvider({ children }: { children: ReactNode }) {
  const overlayRef = useRef<HTMLDivElement>(null)
  const slateLayerRef = useRef<HTMLDivElement>(null)
  const curtainLayerRef = useRef<HTMLDivElement>(null)
  const animationsRef = useRef<Partial<Record<TransitionKind, AnimationItem>>>({})
  const activeRef = useRef<ActiveTransition | null>(null)
  const pendingTimersRef = useRef<Set<number>>(new Set())

  const getLayer = useCallback(
    (kind: TransitionKind) => (kind === 'slate' ? slateLayerRef.current : curtainLayerRef.current),
    [],
  )

  const hideAllLayers = useCallback(() => {
    if (slateLayerRef.current) delete slateLayerRef.current.dataset.active
    if (curtainLayerRef.current) delete curtainLayerRef.current.dataset.active
  }, [])

  const stopActive = useCallback((notifyEnd: boolean) => {
    const active = activeRef.current
    if (!active) {
      hideAllLayers()
      hideOverlay(overlayRef.current)
      return
    }
    activeRef.current = null
    if (active.rafId !== null) cancelAnimationFrame(active.rafId)
    if (active.swapTimer !== null) clearTimeout(active.swapTimer)
    if (active.endTimer !== null) clearTimeout(active.endTimer)
    active.cancelAudio?.()
    hideAllLayers()
    hideOverlay(overlayRef.current)
    if (notifyEnd) active.onEnd?.()
  }, [hideAllLayers])

  const start = useCallback((kind: TransitionKind, options: TransitionRunOptions = {}): TransitionHandle => {
    const { onSwap, onEnd } = options
    const spec = TRANSITIONS[kind]
    const assets = getLoadedTransitionAssets(kind)
    const container = overlayRef.current
    const layer = getLayer(kind)
    if (!assets || !container || !layer || prefersReducedMotion()) {
      onSwap?.()
      onEnd?.()
      return noopHandle
    }

    const now = performance.now()
    const startedAt = options.startedAt ?? now
    const initialElapsed = Math.max(0, now - startedAt)
    if (initialElapsed >= spec.durationMs) {
      onSwap?.()
      onEnd?.()
      return noopHandle
    }

    stopActive(true)

    let animation = animationsRef.current[kind]
    if (!animation) {
      try {
        animation = assets.lottie.loadAnimation({
          container: layer,
          renderer: 'svg',
          loop: false,
          autoplay: false,
          animationData: cloneAnimationData(assets.animationData),
          rendererSettings: {
            preserveAspectRatio: 'xMidYMid slice',
          },
        })
        animationsRef.current[kind] = animation
      } catch {
        hideAllLayers()
        hideOverlay(container)
        onSwap?.()
        onEnd?.()
        return noopHandle
      }
    }

    try {
      animation.goToAndStop(transitionFrameAt(kind, initialElapsed), true)
    } catch {
      hideAllLayers()
      hideOverlay(container)
      onSwap?.()
      onEnd?.()
      return noopHandle
    }

    hideAllLayers()
    layer.dataset.active = 'true'
    showOverlay(container, kind)

    const active: ActiveTransition = {
      kind,
      startedAt,
      rafId: null,
      swapTimer: null,
      endTimer: null,
      cancelAudio: null,
      swapped: false,
      onEnd,
    }
    activeRef.current = active
    active.cancelAudio = scheduleTransitionAudio(spec.cues, startedAt, now)

    const runSwap = () => {
      if (activeRef.current !== active || active.swapped) return
      active.swapped = true
      if (active.swapTimer !== null) {
        clearTimeout(active.swapTimer)
        active.swapTimer = null
      }
      try {
        animation.goToAndStop(transitionFrameAt(kind, performance.now() - startedAt), true)
      } catch {
        // Ignore rendering errors so screen swap always completes.
      }
      onSwap?.()
    }

    const finish = () => {
      if (activeRef.current !== active) return
      if (onSwap && !active.swapped) runSwap()
      stopActive(true)
    }

    if (onSwap) {
      const swapTarget = startedAt + spec.swapMs
      const scheduleSwap = () => {
        if (activeRef.current !== active || active.swapped) return
        const remaining = swapTarget - performance.now()
        if (remaining <= 0) {
          runSwap()
        } else {
          active.swapTimer = window.setTimeout(scheduleSwap, Math.ceil(remaining))
        }
      }
      scheduleSwap()
    }

    const remainingDuration = Math.max(0, startedAt + spec.durationMs - now)
    active.endTimer = window.setTimeout(finish, Math.ceil(remainingDuration) + 50)

    const tick = () => {
      if (activeRef.current !== active) return
      const elapsed = performance.now() - startedAt
      if (elapsed >= spec.durationMs) {
        finish()
        return
      }
      try {
        animation.goToAndStop(transitionFrameAt(kind, elapsed), true)
      } catch {
        finish()
        return
      }
      if (onSwap && !active.swapped && elapsed >= spec.swapMs) {
        runSwap()
      }
      active.rafId = requestAnimationFrame(tick)
    }
    active.rafId = requestAnimationFrame(tick)

    return {
      cancel() {
        if (activeRef.current === active) stopActive(true)
      },
    }
  }, [getLayer, hideAllLayers, stopActive])

  const scheduleAt = useCallback((kind: TransitionKind, startAt: number): (() => void) => {
    let cancelled = false
    let timer: number | null = null

    const trigger = () => {
      if (timer !== null) {
        pendingTimersRef.current.delete(timer)
        timer = null
      }
      if (cancelled) return
      const remaining = startAt - performance.now()
      if (remaining > 0) {
        timer = window.setTimeout(trigger, Math.ceil(remaining))
        pendingTimersRef.current.add(timer)
        return
      }
      start(kind, { startedAt: startAt })
    }

    const delay = Math.max(0, Math.ceil(startAt - performance.now()))
    timer = window.setTimeout(trigger, delay)
    pendingTimersRef.current.add(timer)

    return () => {
      cancelled = true
      if (timer !== null) {
        clearTimeout(timer)
        pendingTimersRef.current.delete(timer)
        timer = null
      }
    }
  }, [start])

  const cancel = useCallback(() => {
    stopActive(true)
  }, [stopActive])

  const getCameraSoundDelay = useCallback(
    () => cameraSoundDelay(
      activeRef.current?.kind === 'slate' ? activeRef.current.startedAt : null,
      performance.now(),
    ),
    [],
  )

  useEffect(() => {
    const pendingTimers = pendingTimersRef.current
    const animations = animationsRef.current
    return () => {
      for (const timer of pendingTimers) clearTimeout(timer)
      pendingTimers.clear()
      stopActive(false)
      for (const kind of Object.keys(animations) as TransitionKind[]) {
        animations[kind]?.destroy()
        delete animations[kind]
      }
    }
  }, [stopActive])

  const controller = useMemo<ScreenTransitionController>(
    () => ({ start, scheduleAt, cancel, getCameraSoundDelay }),
    [cancel, getCameraSoundDelay, scheduleAt, start],
  )

  return (
    <ScreenTransitionContext.Provider value={controller}>
      {children}
      <div
        ref={overlayRef}
        className={styles.overlay}
        popover="manual"
        aria-hidden="true"
      >
        <div ref={slateLayerRef} className={styles.layer} data-layer="slate" />
        <div ref={curtainLayerRef} className={styles.layer} data-layer="curtain" />
      </div>
    </ScreenTransitionContext.Provider>
  )
}

export function useScreenTransition(): ScreenTransitionController {
  return useContext(ScreenTransitionContext)
}
