import { useId, useLayoutEffect, useRef, type ButtonHTMLAttributes, type MouseEvent, type ReactNode } from 'react'
import styles from './Controls.module.css'

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  tone?: 'white' | 'violet' | 'raised' | 'light'
  size?: 'normal' | 'large' | 'compact'
}

export function Button({ tone = 'white', size = 'normal', className, children, ...props }: ButtonProps) {
  return (
    <button type="button" {...props} className={`${styles.button} ${styles[tone]} ${styles[size]} ${className ?? ''}`}>
      {children}
    </button>
  )
}

// Native dialogs get backdrop events on the dialog itself, including clicks on its padding.
function onBackdrop(event: MouseEvent<HTMLDialogElement>) {
  if (event.target !== event.currentTarget) return false
  const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect()
  return event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom
}

export function Modal({ open, title, children, onClose, wide, compact, locked }: {
  open: boolean
  title: string
  children: ReactNode
  onClose: () => void
  wide?: boolean
  compact?: boolean
  locked?: boolean
}) {
  const id = useId()
  const panel = useRef<HTMLDialogElement>(null)
  const pressedOutside = useRef(false)
  useLayoutEffect(() => {
    const dialog = panel.current
    if (!open || !dialog) return
    pressedOutside.current = false
    dialog.showModal()
    dialog.querySelector<HTMLElement>('[data-initial-focus]')?.focus()
    return () => dialog.close()
  }, [open])

  return (
    <dialog ref={panel} className={`${styles.panel} ${wide ? styles.wide : compact ? styles.narrow : ''}`}
      aria-labelledby={id}
      data-sound={locked ? 'none' : undefined}
      onPointerDown={event => { pressedOutside.current = !locked && onBackdrop(event) }}
      onPointerCancel={() => { pressedOutside.current = false }}
      onClick={event => {
        if (!locked && pressedOutside.current && onBackdrop(event)) onClose()
        pressedOutside.current = false
      }}
      onCancel={event => {
        event.preventDefault()
        if (!locked) onClose()
      }}>
      <h2 id={id}>{title}</h2>
      {children}
    </dialog>
  )
}
