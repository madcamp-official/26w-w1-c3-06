export interface BlockedDevices {
  camera: boolean
  microphone: boolean
}

type Kind = 'video' | 'audio'

export function deviceNames({ camera, microphone }: BlockedDevices) {
  if (camera && microphone) return '카메라와 마이크'
  return microphone ? '마이크' : '카메라'
}

async function isBlocked(kind: Kind) {
  try {
    const name = (kind === 'video' ? 'camera' : 'microphone') as PermissionName
    const { state } = await navigator.permissions.query({ name })
    // Asking again after a dismissed prompt would only show the prompt again.
    if (state !== 'granted') return true
  } catch {
    // Some browsers cannot report these permissions, so try the device itself.
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ [kind]: true })
    stream.getTracks().forEach(track => track.stop())
    return false
  } catch {
    return true
  }
}

// A combined request fails as a whole, so check each device to tell which one is the problem.
export async function findBlockedDevices(): Promise<BlockedDevices> {
  const camera = await isBlocked('video')
  const microphone = await isBlocked('audio')
  return camera || microphone ? { camera, microphone } : { camera: true, microphone: true }
}

export function endedDevices(stream: MediaStream): BlockedDevices {
  const ended = (track: MediaStreamTrack) => track.readyState === 'ended'
  return { camera: stream.getVideoTracks().some(ended), microphone: stream.getAudioTracks().some(ended) }
}
