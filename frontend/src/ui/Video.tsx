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

export function needsReloadToLoop(
  nav: Pick<Navigator, 'userAgent' | 'platform' | 'maxTouchPoints'> | undefined =
    typeof navigator !== 'undefined' ? navigator : undefined,
): boolean {
  if (!nav) return false
  if (/iPad|iPhone|iPod/i.test(nav.userAgent ?? '')) return true
  return nav.platform === 'MacIntel' && (nav.maxTouchPoints ?? 0) > 1
}

export async function replayAfterEnd(
  element: Pick<HTMLVideoElement, 'load' | 'play'>,
  setBlocked: (blocked: boolean) => void,
): Promise<void> {
  element.load()
  try {
    await element.play()
    setBlocked(false)
  } catch {
    setBlocked(true)
  }
}

export async function playFromUserGesture(
  element: Pick<HTMLVideoElement, 'ended' | 'muted' | 'load' | 'play'>,
  options: { muted: boolean; reloadToLoop: boolean },
  setBlocked: (blocked: boolean) => void,
): Promise<void> {
  element.muted = options.muted
  if (options.reloadToLoop && element.ended) element.load()
  try {
    await element.play()
    setBlocked(false)
  } catch {
    setBlocked(true)
  }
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
  const playbackRun = useRef(0)
  const [blocked, setBlocked] = useState(false)
  const source = scene?.video
  const reloadToLoop = needsReloadToLoop()
  useEffect(() => {
    const element = video.current
    if (!element || !source) return
    const run = ++playbackRun.current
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
        if (active && playbackRun.current === run) setBlocked(false)
      }).catch(() => {
        if (!muted && controls && active) {
          element.muted = true
          void element.play().catch(() => { if (active && playbackRun.current === run) setBlocked(true) })
        } else if (active && playbackRun.current === run) setBlocked(true)
      })
    }, () => { if (active && play && playbackRun.current === run) setBlocked(true) })
    return () => {
      active = false
      playbackRun.current += 1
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
        muted={muted} playsInline loop={play && !reloadToLoop} controls={controls} preload="auto"
        aria-label={label}
        onEnded={event => {
          if (!play || !reloadToLoop) return
          const run = playbackRun.current
          void replayAfterEnd(event.currentTarget, next => {
            if (playbackRun.current === run) setBlocked(next)
          })
        }}
        onTimeUpdate={event => {
          const element = event.currentTarget
          if (play && scene && !Number.isFinite(element.duration) && element.currentTime >= scene.lengthMs / 1000) {
            if (reloadToLoop) {
              const run = playbackRun.current
              void replayAfterEnd(element, next => {
                if (playbackRun.current === run) setBlocked(next)
              })
            } else {
              element.currentTime = 0
            }
          }
        }}
      />
      {blocked && play && !controls && (
        <button type="button" className={styles.play} aria-label={`${label} 재생`} onClick={() => {
          const element = video.current
          if (!element) return
          const run = playbackRun.current
          void playFromUserGesture(element, { muted, reloadToLoop }, next => {
            if (playbackRun.current === run) setBlocked(next)
          })
        }}>▶</button>
      )}
    </div>
  )
}
