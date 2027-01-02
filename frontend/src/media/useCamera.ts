import { useCallback, useEffect, useRef, useState } from 'react'
import { cropCamera } from './crop'
import { type BlockedDevices, findBlockedDevices } from './devices'

interface Camera {
  stream: MediaStream
  /** The tracks of the real devices. They end when a device is lost. */
  devices: MediaStreamTrack[]
  release(): void
}

const fakeCameraMode = import.meta.env.DEV ? new URLSearchParams(window.location.search).get('fakeCamera') : null

async function openDevices(): Promise<Omit<Camera, 'devices'>> {
  if (import.meta.env.DEV) {
    if (fakeCameraMode === 'blocked') throw new Error('Synthetic camera unavailable')
    if (fakeCameraMode === '1') return (await import('./fakeCamera')).createFakeCamera()
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { width: { ideal: 1920 }, height: { ideal: 1080 } },
    audio: true,
  })
  return { stream, release: () => stream.getTracks().forEach(track => track.stop()) }
}

async function requestCamera(): Promise<Camera> {
  const source = await openDevices()
  const devices = source.stream.getTracks()
  try {
    const cropped = await cropCamera(source.stream)
    return {
      stream: cropped.stream,
      devices,
      release() {
        cropped.release()
        source.release()
      },
    }
  } catch {
    // The full picture is better than no game.
    return { ...source, devices }
  }
}

export type CameraStatus = 'idle' | 'loading' | 'ready' | 'blocked'

const noneBlocked: BlockedDevices = { camera: false, microphone: false }
const allBlocked: BlockedDevices = { camera: true, microphone: true }

export function useCamera() {
  const [status, setStatus] = useState<CameraStatus>('idle')
  const [blocked, setBlocked] = useState(noneBlocked)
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
    async function open() {
      release()
      const attempt = version.current
      setStream(null)
      setBlocked(noneBlocked)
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
          setStatus('loading')
          void diagnose(true)
        }
        for (const track of camera.devices) track.addEventListener('ended', disconnected, { once: true })
        if (camera.devices.some(track => track.readyState === 'ended')) {
          disconnected()
          return
        }
        setStream(camera.stream)
        setStatus('ready')
      } catch {
        if (version.current === attempt) await diagnose(false)
      }
    }

    async function diagnose(wasConnected: boolean) {
      const attempt = version.current
      const devices = fakeCameraMode ? allBlocked : await findBlockedDevices()
      if (version.current !== attempt) return
      // Unplugging a headset moves the microphone to another device, which is ready to use.
      if (!devices && wasConnected) return open()
      setBlocked(devices ?? allBlocked)
      setStatus('blocked')
    }

    await open()
  }, [release])

  useEffect(() => release, [release])
  return { stream, status, blocked, connect, stop }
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
