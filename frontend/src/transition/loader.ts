import type { LottiePlayer } from 'lottie-web/build/player/lottie_light'

export interface SlateAssets {
  readonly lottie: LottiePlayer
  readonly animationData: Record<string, unknown>
}

let loaded: SlateAssets | null = null
let pending: Promise<SlateAssets | null> | null = null

export function preloadSlateAssets(): Promise<SlateAssets | null> {
  if (loaded) return Promise.resolve(loaded)
  if (pending) return pending
  pending = Promise.all([
    import('lottie-web/build/player/lottie_light'),
    import('./slate-transition.json'),
  ])
    .then(([lottieModule, dataModule]) => {
      const lottie = lottieModule.default
      const animationData = dataModule.default as Record<string, unknown>
      if (!lottie || !animationData) return null
      loaded = { lottie, animationData }
      return loaded
    })
    .catch(() => null)
  return pending
}

export function getLoadedSlateAssets(): SlateAssets | null {
  return loaded
}

export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}
