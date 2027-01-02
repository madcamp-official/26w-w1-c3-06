import { useEffect, useRef, useState } from 'react'
import type { Scene } from '../game/machine'
import { openVideo } from '../media/source'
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
  return <video ref={video} className={`${styles.mirrored} ${styles.live}`} autoPlay muted playsInline aria-label="카메라 미리보기" />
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
  const source = scene?.video
  useEffect(() => {
    const element = video.current
    if (!element || !source) return
    let active = true
    let release = () => undefined as void
    void openVideo(source).then(opened => {
      if (!active) {
        opened.release()
        return
      }
      release = opened.release
      element.src = opened.url
      if (!play) return
      void element.play().then(() => {
        if (active) setBlocked(false)
      }).catch(() => {
        if (!muted && controls && active) {
          element.muted = true
          void element.play().catch(() => { if (active) setBlocked(true) })
        } else if (active) setBlocked(true)
      })
    }, () => { if (active && play) setBlocked(true) })
    return () => {
      active = false
      element.pause()
      element.removeAttribute('src')
      element.load()
      release()
    }
  }, [source, play, muted, controls])

  if (!source) return <div className={styles.placeholder} role="img" aria-label={`${label} 없음`} />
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
