import type { TransitionKind } from './schedule'
import type { ScreenTransitionController, TransitionHandle } from './ScreenTransition'

export interface PendingTransition {
  isPending(): boolean
  start(controller: Pick<ScreenTransitionController, 'start'>, kind: TransitionKind, onSwap: () => void): boolean
  cancel(notify?: boolean): void
}

export function createPendingTransition(
  onPendingChange?: (pending: boolean) => void,
): PendingTransition {
  let pending = false
  let handle: TransitionHandle | null = null

  function clearPending(notify: boolean) {
    handle = null
    if (!pending) return
    pending = false
    if (notify) onPendingChange?.(false)
  }

  return {
    isPending: () => pending,
    start(controller, kind, onSwap) {
      if (pending) return false
      pending = true
      onPendingChange?.(true)
      let swapped = false
      const nextHandle = controller.start(kind, {
        onSwap: () => {
          swapped = true
          handle = null
          pending = false
          onSwap()
        },
        onEnd: () => {
          if (!swapped) clearPending(true)
        },
      })
      if (!swapped) handle = nextHandle
      return true
    },
    cancel(notify = true) {
      const current = handle
      clearPending(notify)
      current?.cancel()
    },
  }
}
