import type { LottiePlayer } from 'lottie-web/build/player/lottie_light'
import type { TransitionKind } from './schedule'

export interface TransitionAssets {
  readonly lottie: LottiePlayer
  readonly animationData: Record<string, unknown>
}

let lottiePromise: Promise<LottiePlayer | null> | null = null
const loaded: Partial<Record<TransitionKind, TransitionAssets>> = {}
const pending: Partial<Record<TransitionKind, Promise<TransitionAssets | null>>> = {}

function loadLottie(): Promise<LottiePlayer | null> {
  if (lottiePromise) return lottiePromise
  lottiePromise = import('lottie-web/build/player/lottie_light')
    .then(module => module.default ?? null)
    .catch(() => null)
  return lottiePromise
}

function loadAnimationData(kind: TransitionKind): Promise<Record<string, unknown> | null> {
  const modulePromise = kind === 'slate'
    ? import('./slate-transition.json')
    : import('./curtain-transition.json')
  return modulePromise
    .then(module => (module.default as Record<string, unknown>) ?? null)
    .catch(() => null)
}

export function preloadTransitionAssets(kind: TransitionKind): Promise<TransitionAssets | null> {
  const cached = loaded[kind]
  if (cached) return Promise.resolve(cached)
  const inflight = pending[kind]
  if (inflight) return inflight
  const task = Promise.all([loadLottie(), loadAnimationData(kind)])
    .then(([lottie, animationData]) => {
      if (!lottie || !animationData) return null
      const assets: TransitionAssets = { lottie, animationData }
      loaded[kind] = assets
      return assets
    })
    .catch(() => null)
  pending[kind] = task
  return task
}

export function getLoadedTransitionAssets(kind: TransitionKind): TransitionAssets | null {
  return loaded[kind] ?? null
}

export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}
