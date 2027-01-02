import { createContext, useCallback, useContext, useEffect, useMemo, useRef, type ReactNode } from 'react'
import type { AnimationItem } from 'lottie-web/build/player/lottie_light'
import { slateTransitionCues } from '../audio/cues'
import { audio } from '../audio/player'
import { getLoadedSlateAssets, prefersReducedMotion } from './loader'
import { cameraSoundDelay, SLATE_DURATION_MS, SLATE_SWAP_MS, slateFrameAt } from './schedule'
import styles from './SlateTransition.module.css'

export interface TransitionRunOptions {
  startedAt?: number
  onSwap?: () => void
  onEnd?: () => void
}

export interface TransitionHandle {
  cancel(): void
}

export interface SlateTransitionController {
  start(options?: TransitionRunOptions): TransitionHandle
  scheduleAt(startAt: number): () => void
  cancel(): void
  getCameraSoundDelay(): number
}

interface ActiveTransition {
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

const defaultController: SlateTransitionController = {
  start(options) {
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

const SlateTransitionContext = createContext<SlateTransitionController>(defaultController)

function isPopoverOpen(element: HTMLElement): boolean {
  try {
    return element.matches(':popover-open')
  } catch {
    return false
  }
}

function showOverlay(element: HTMLElement) {
  element.dataset.active = 'true'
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
}

function cloneAnimationData(data: Record<string, unknown>): Record<string, unknown> {
  if (typeof structuredClone === 'function') return structuredClone(data)
  return JSON.parse(JSON.stringify(data)) as Record<string, unknown>
}

function scheduleTransitionAudio(startedAt: number, now: number): () => void {
  const timers = new Set<number>()
  let cancelled = false

  for (const cue of slateTransitionCues) {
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

export function SlateTransitionProvider({ children }: { children: ReactNode }) {
  const overlayRef = useRef<HTMLDivElement>(null)
  const animationRef = useRef<AnimationItem | null>(null)
  const activeRef = useRef<ActiveTransition | null>(null)
  const pendingTimersRef = useRef<Set<number>>(new Set())

  const stopActive = useCallback((notifyEnd: boolean) => {
    const active = activeRef.current
    if (!active) {
      hideOverlay(overlayRef.current)
      return
    }
    activeRef.current = null
    if (active.rafId !== null) cancelAnimationFrame(active.rafId)
    if (active.swapTimer !== null) clearTimeout(active.swapTimer)
    if (active.endTimer !== null) clearTimeout(active.endTimer)
    active.cancelAudio?.()
    hideOverlay(overlayRef.current)
    if (notifyEnd) active.onEnd?.()
  }, [])

  const start = useCallback((options: TransitionRunOptions = {}): TransitionHandle => {
    const { onSwap, onEnd } = options
    const assets = getLoadedSlateAssets()
    const container = overlayRef.current
    if (!assets || !container || prefersReducedMotion()) {
      onSwap?.()
      onEnd?.()
      return noopHandle
    }

    const now = performance.now()
    const startedAt = options.startedAt ?? now
    const initialElapsed = Math.max(0, now - startedAt)
    if (initialElapsed >= SLATE_DURATION_MS) {
      onSwap?.()
      onEnd?.()
      return noopHandle
    }

    stopActive(true)

    let animation = animationRef.current
    if (!animation) {
      try {
        animation = assets.lottie.loadAnimation({
          container,
          renderer: 'svg',
          loop: false,
          autoplay: false,
          animationData: cloneAnimationData(assets.animationData),
          rendererSettings: {
            preserveAspectRatio: 'xMidYMid slice',
          },
        })
        animationRef.current = animation
      } catch {
        hideOverlay(container)
        onSwap?.()
        onEnd?.()
        return noopHandle
      }
    }

    try {
      animation.goToAndStop(slateFrameAt(initialElapsed), true)
    } catch {
      hideOverlay(container)
      onSwap?.()
      onEnd?.()
      return noopHandle
    }

    showOverlay(container)

    const active: ActiveTransition = {
      startedAt,
      rafId: null,
      swapTimer: null,
      endTimer: null,
      cancelAudio: null,
      swapped: false,
      onEnd,
    }
    activeRef.current = active
    active.cancelAudio = scheduleTransitionAudio(startedAt, now)

    const runSwap = () => {
      if (activeRef.current !== active || active.swapped) return
      active.swapped = true
      if (active.swapTimer !== null) {
        clearTimeout(active.swapTimer)
        active.swapTimer = null
      }
      try {
        animation.goToAndStop(slateFrameAt(performance.now() - startedAt), true)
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
      const swapTarget = startedAt + SLATE_SWAP_MS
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

    const remainingDuration = Math.max(0, startedAt + SLATE_DURATION_MS - now)
    active.endTimer = window.setTimeout(finish, Math.ceil(remainingDuration) + 50)

    const tick = () => {
      if (activeRef.current !== active) return
      const elapsed = performance.now() - startedAt
      if (elapsed >= SLATE_DURATION_MS) {
        finish()
        return
      }
      try {
        animation.goToAndStop(slateFrameAt(elapsed), true)
      } catch {
        finish()
        return
      }
      if (onSwap && !active.swapped && elapsed >= SLATE_SWAP_MS) {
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
  }, [stopActive])

  const scheduleAt = useCallback((startAt: number): (() => void) => {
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
      start({ startedAt: startAt })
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
    () => cameraSoundDelay(activeRef.current?.startedAt ?? null, performance.now()),
    [],
  )

  useEffect(() => {
    const pendingTimers = pendingTimersRef.current
    return () => {
      for (const timer of pendingTimers) clearTimeout(timer)
      pendingTimers.clear()
      stopActive(false)
      animationRef.current?.destroy()
      animationRef.current = null
    }
  }, [stopActive])

  const controller = useMemo<SlateTransitionController>(
    () => ({ start, scheduleAt, cancel, getCameraSoundDelay }),
    [cancel, getCameraSoundDelay, scheduleAt, start],
  )

  return (
    <SlateTransitionContext.Provider value={controller}>
      {children}
      <div
        ref={overlayRef}
        className={styles.overlay}
        popover="manual"
        aria-hidden="true"
      />
    </SlateTransitionContext.Provider>
  )
}

export function useSlateTransition(): SlateTransitionController {
  return useContext(SlateTransitionContext)
}
