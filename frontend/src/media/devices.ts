export interface BlockedDevices {
  camera: boolean
  microphone: boolean
}

type Kind = 'video' | 'audio'

export function deviceNames({ camera, microphone }: BlockedDevices) {
  if (camera && microphone) return '카메라와 마이크'
  return microphone ? '마이크' : '카메라'
}

type Access = 'available' | 'blocked' | 'undecided'

async function checkAccess(kind: Kind): Promise<Access> {
  try {
    const name = (kind === 'video' ? 'camera' : 'microphone') as PermissionName
    const { state } = await navigator.permissions.query({ name })
    if (state === 'denied') return 'blocked'
    // Asking again after a dismissed prompt would only show the prompt again.
    if (state === 'prompt') return 'undecided'
  } catch {
    // Some browsers cannot report these permissions, so try the device itself.
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ [kind]: true })
    stream.getTracks().forEach(track => track.stop())
    return 'available'
  } catch {
    return 'blocked'
  }
}

// Requests fail as a whole, and Chrome ends both tracks when either permission is turned off,
// so check each device to tell which one is the problem.
export async function findBlockedDevices(): Promise<BlockedDevices | null> {
  const video = await checkAccess('video')
  const audio = await checkAccess('audio')
  for (const access of ['blocked', 'undecided']) {
    if (video === access || audio === access) return { camera: video === access, microphone: audio === access }
  }
  return null
}
