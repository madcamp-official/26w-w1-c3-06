import type { SlateTransitionController, TransitionHandle } from './SlateTransition'

export interface PendingTransition {
  isPending(): boolean
  start(controller: Pick<SlateTransitionController, 'start'>, onSwap: () => void): boolean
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
    start(controller, onSwap) {
      if (pending) return false
      pending = true
      onPendingChange?.(true)
      let swapped = false
      const nextHandle = controller.start({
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
