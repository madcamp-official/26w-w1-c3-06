import { useLayoutEffect, useRef, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react'
import styles from './Stage.module.css'

const WIDTH = 1280
const HEIGHT = 832

function subscribe(onResize: () => void) {
  window.addEventListener('resize', onResize)
  return () => window.removeEventListener('resize', onResize)
}

const scale = () => Math.min(window.innerWidth / WIDTH, window.innerHeight / HEIGHT)

export function stageInk(hex: string, night = '#1e0a52') {
  const luminance = (value: string) => {
    const channels = value.slice(1).match(/../g)!.map(channel => {
      const srgb = parseInt(channel, 16) / 255
      return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4
    })
    return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722
  }
  const background = luminance(hex)
  const dark = luminance(night)
  const nightContrast = (Math.max(background, dark) + 0.05) / (Math.min(background, dark) + 0.05)
  const whiteContrast = 1.05 / (background + 0.05)
  if (nightContrast >= 4.5 || nightContrast >= whiteContrast && nightContrast >= (background + 0.05) / 0.05) return night
  return whiteContrast >= (background + 0.05) / 0.05 ? '#ffffff' : '#000000'
}

export const stageAsset = (name: string) => `/design/stage/${name}.svg`

const gameTitle = '누가 배우가 될 상인가'

export function Stage({ children, color, screen, title }: {
  children: ReactNode
  color?: string
  screen: string
  title: string
}) {
  const main = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    document.title = title ? `${title} · ${gameTitle}` : gameTitle
  }, [title])

  // Only move focus when entering a new view, never on a timer or tab update.
  useLayoutEffect(() => {
    main.current?.focus({ preventScroll: true })
  }, [])

  const factor = useSyncExternalStore(subscribe, scale)
  const palette = {
    '--scale': factor,
    ...(color ? { '--scene-color': color, '--scene-ink': stageInk(color) } : {}),
  } as CSSProperties
  return (
    <div className={color ? `${styles.viewport} ${styles.color}` : styles.viewport} style={palette}>
      <main ref={main} tabIndex={-1} aria-label={title || gameTitle} className={styles.stage} data-screen={screen}>
        {children}
      </main>
    </div>
  )
}

export function NumberArt({ value, className }: { value: number; className?: string }) {
  return <img key={value} className={`${styles.number} ${className ?? ''}`} src={stageAsset(`number-${value}`)} alt={String(value)} />
}
