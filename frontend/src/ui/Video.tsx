import { useEffect, useRef, useState } from 'react'
import type { Scene } from '../game/machine'
import styles from './Video.module.css'

export function CameraVideo({ stream }: { stream: MediaStream | null }) {
  const video = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    const element = video.current
    if (!element) return
    element.srcObject = stream
    if (stream) void element.play().catch(() => undefined)
    return () => { element.srcObject = null }
  }, [stream])
  return <video ref={video} className={styles.mirrored} autoPlay muted playsInline aria-label="카메라 미리보기" />
}

export function SceneVideo({ label, scene, play = false, controls = false, muted = true, mirror = !controls }: {
  label: string
  scene?: Scene
  play?: boolean
  controls?: boolean
  muted?: boolean
  mirror?: boolean
}) {
  const video = useRef<HTMLVideoElement>(null)
  const [blocked, setBlocked] = useState(false)
  const blob = scene?.video
  useEffect(() => {
    const element = video.current
    if (!element || !blob) return
    let active = true
    const url = URL.createObjectURL(blob)
    element.src = url
    if (play) {
      void element.play().then(() => {
        if (active) setBlocked(false)
      }).catch(() => {
        if (!muted && controls && active) {
          element.muted = true
          void element.play().catch(() => { if (active) setBlocked(true) })
        } else if (active) setBlocked(true)
      })
    }
    return () => {
      active = false
      element.pause()
      element.removeAttribute('src')
      element.load()
      URL.revokeObjectURL(url)
    }
  }, [blob, play, muted, controls])

  if (!blob) return <div className={styles.placeholder} role="img" aria-label={`${label} 없음`} />
  return (
    <div className={styles.player}>
      <video
        ref={video} className={mirror ? styles.mirrored : undefined}
        muted={muted} playsInline loop={play} controls={controls} preload="auto"
        aria-label={label}
        onTimeUpdate={event => {
          const element = event.currentTarget
          if (play && scene && !Number.isFinite(element.duration) && element.currentTime >= scene.lengthMs / 1000) {
            element.currentTime = 0
          }
        }}
      />
      {blocked && play && !controls && (
        <button type="button" className={styles.play} aria-label={`${label} 재생`} onClick={() => {
          const element = video.current
          if (!element) return
          element.muted = muted
          void element.play().then(() => setBlocked(false)).catch(() => undefined)
        }}>▶</button>
      )}
    </div>
  )
}
