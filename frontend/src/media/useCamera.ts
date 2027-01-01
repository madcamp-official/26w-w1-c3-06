import { useCallback, useEffect, useRef, useState } from 'react'

interface Camera {
  stream: MediaStream
  release(): void
}

const fakeCameraMode = import.meta.env.DEV ? new URLSearchParams(window.location.search).get('fakeCamera') : null

async function requestCamera(): Promise<Camera> {
  if (import.meta.env.DEV) {
    if (fakeCameraMode === 'blocked') throw new Error('Synthetic camera unavailable')
    if (fakeCameraMode === '1') return (await import('./fakeCamera')).createFakeCamera()
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { width: { ideal: 960 }, height: { ideal: 640 } },
    audio: true,
  })
  return { stream, release: () => stream.getTracks().forEach(track => track.stop()) }
}

export type CameraStatus = 'idle' | 'loading' | 'ready' | 'blocked'

export function useCamera() {
  const [status, setStatus] = useState<CameraStatus>('idle')
  const [stream, setStream] = useState<MediaStream | null>(null)
  const current = useRef<Camera | null>(null)
  const version = useRef(0)

  const release = useCallback(() => {
    version.current += 1
    current.current?.release()
    current.current = null
  }, [])

  const stop = useCallback(() => {
    release()
    setStream(null)
    setStatus('idle')
  }, [release])

  const connect = useCallback(async () => {
    release()
    const attempt = version.current
    setStream(null)
    setStatus('loading')
    try {
      const camera = await requestCamera()
      if (version.current !== attempt) {
        camera.release()
        return
      }
      current.current = camera
      const disconnected = () => {
        if (version.current !== attempt) return
        release()
        setStream(null)
        setStatus('blocked')
      }
      for (const track of camera.stream.getTracks()) track.addEventListener('ended', disconnected, { once: true })
      if (camera.stream.getTracks().some(track => track.readyState === 'ended')) {
        disconnected()
        return
      }
      setStream(camera.stream)
      setStatus('ready')
    } catch {
      if (version.current === attempt) setStatus('blocked')
    }
  }, [release])

  useEffect(() => release, [release])
  return { stream, status, connect, stop }
}

export function useMicrophoneLevel(stream: MediaStream | null) {
  const [level, setLevel] = useState(0)
  useEffect(() => {
    if (!stream?.getAudioTracks().length) return
    let context: AudioContext | undefined
    let frame = 0
    try {
      context = new AudioContext()
      const analyser = context.createAnalyser()
      analyser.fftSize = 512
      const source = context.createMediaStreamSource(stream)
      source.connect(analyser)
      void context.resume().catch(() => undefined)
      const samples = new Float32Array(analyser.fftSize)
      const measure = () => {
        analyser.getFloatTimeDomainData(samples)
        const mean = samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length
        setLevel(Math.min(12, Math.round(Math.sqrt(mean) * 95)))
        frame = requestAnimationFrame(measure)
      }
      frame = requestAnimationFrame(measure)
    } catch {
      // Camera preview is usable without an analyzer.
    }
    return () => {
      cancelAnimationFrame(frame)
      void context?.close().catch(() => undefined)
    }
  }, [stream])
  return stream ? level : 0
}
