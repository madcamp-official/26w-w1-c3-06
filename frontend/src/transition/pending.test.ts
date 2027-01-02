import { describe, expect, it, vi } from 'vitest'
import { createPendingTransition } from './pending'
import type { TransitionKind } from './schedule'
import type { TransitionRunOptions } from './ScreenTransition'

function createFakeController() {
  let activeOptions: TransitionRunOptions | null = null
  const cancelCalls = vi.fn()
  const start = vi.fn((_kind: TransitionKind, options: TransitionRunOptions = {}) => {
    activeOptions = options
    return {
      cancel() {
        cancelCalls()
        const current = activeOptions
        activeOptions = null
        current?.onEnd?.()
      },
    }
  })
  return {
    controller: { start },
    start,
    cancelCalls,
    fireSwap() {
      activeOptions?.onSwap?.()
    },
    fireEnd() {
      const current = activeOptions
      activeOptions = null
      current?.onEnd?.()
    },
  }
}

describe('createPendingTransition', () => {
  it('passes kind, ignores double trigger while pending, and keeps active transition alive if cancelled after swap', () => {
    const fake = createFakeController()
    const states: boolean[] = []
    const onSwap = vi.fn()
    const pending = createPendingTransition(value => states.push(value))

    expect(pending.start(fake.controller, 'curtain', onSwap)).toBe(true)
    expect(pending.isPending()).toBe(true)
    expect(states).toEqual([true])
    expect(fake.start).toHaveBeenCalledWith('curtain', expect.any(Object))

    // Second click before swap is ignored.
    expect(pending.start(fake.controller, 'curtain', onSwap)).toBe(false)
    expect(fake.start).toHaveBeenCalledTimes(1)

    // Swap at 900ms navigates and clears the pending handle so unmount does not cancel the overlay.
    fake.fireSwap()
    expect(onSwap).toHaveBeenCalledTimes(1)
    expect(pending.isPending()).toBe(false)

    pending.cancel(false)
    expect(fake.cancelCalls).not.toHaveBeenCalled()
  })

  it('cancels a pending transition before swap so the user can trigger again after leaving or camera block', () => {
    const fake = createFakeController()
    const states: boolean[] = []
    const onSwap = vi.fn()
    const pending = createPendingTransition(value => states.push(value))

    expect(pending.start(fake.controller, 'curtain', onSwap)).toBe(true)
    expect(states).toEqual([true])

    pending.cancel()
    expect(fake.cancelCalls).toHaveBeenCalledTimes(1)
    expect(onSwap).not.toHaveBeenCalled()
    expect(pending.isPending()).toBe(false)
    expect(states).toEqual([true, false])

    // Triggering again after recovery succeeds.
    expect(pending.start(fake.controller, 'curtain', onSwap)).toBe(true)
    expect(fake.start).toHaveBeenCalledTimes(2)
    fake.fireSwap()
    expect(onSwap).toHaveBeenCalledTimes(1)
  })

  it('resets pending state if the transition ends externally before swap', () => {
    const fake = createFakeController()
    const states: boolean[] = []
    const onSwap = vi.fn()
    const pending = createPendingTransition(value => states.push(value))

    pending.start(fake.controller, 'curtain', onSwap)
    fake.fireEnd()

    expect(pending.isPending()).toBe(false)
    expect(states).toEqual([true, false])
    expect(onSwap).not.toHaveBeenCalled()

    expect(pending.start(fake.controller, 'curtain', onSwap)).toBe(true)
  })

  it('swaps immediately when the transition falls back synchronously (unloaded assets or reduced motion)', () => {
    const cancel = vi.fn()
    const immediateController = {
      start(_kind: TransitionKind, options: TransitionRunOptions = {}) {
        options.onSwap?.()
        options.onEnd?.()
        return { cancel }
      },
    }
    const onSwap = vi.fn()
    const pending = createPendingTransition()

    expect(pending.start(immediateController, 'curtain', onSwap)).toBe(true)
    expect(onSwap).toHaveBeenCalledTimes(1)
    expect(pending.isPending()).toBe(false)

    pending.cancel()
    expect(cancel).not.toHaveBeenCalled()
  })
})
