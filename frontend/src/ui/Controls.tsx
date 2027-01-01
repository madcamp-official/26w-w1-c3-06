import { useEffect, useId, useRef, type ButtonHTMLAttributes, type KeyboardEvent, type ReactNode } from 'react'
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

export function Modal({ title, children, onClose, wide, compact }: {
  title: string
  children: ReactNode
  onClose: () => void
  wide?: boolean
  compact?: boolean
}) {
  const id = useId()
  const panel = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const previous = document.activeElement
    panel.current?.querySelector<HTMLElement>('input, button:not(:disabled)')?.focus()
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus() }
  }, [])

  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') onClose()
    if (event.key !== 'Tab') return
    const items = panel.current?.querySelectorAll<HTMLElement>('input:not(:disabled), button:not(:disabled), a[href]')
    if (!items?.length) return
    const first = items[0]
    const last = items[items.length - 1]
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault()
      last.focus()
    }
    if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first.focus()
    }
  }

  return (
    <div className={styles.overlay}>
      <div ref={panel} className={`${styles.panel} ${wide ? styles.wide : compact ? styles.narrow : ''}`} role="dialog" aria-modal="true" aria-labelledby={id} onKeyDown={keyDown}>
        <h2 id={id}>{title}</h2>
        {children}
      </div>
    </div>
  )
}
