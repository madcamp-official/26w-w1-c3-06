import { afterEach, expect, it, vi } from 'vitest'
import { deviceNames, findBlockedDevices } from './devices'

afterEach(() => vi.unstubAllGlobals())

function stubDevices(permissions: Record<string, string> | null, missing: string[] = []) {
  const getUserMedia = vi.fn(async (constraints: object) => {
    if (missing.some(kind => kind in constraints)) throw new Error('NotFoundError')
    return { getTracks: () => [{ stop: vi.fn() }] }
  })
  vi.stubGlobal('navigator', {
    mediaDevices: { getUserMedia },
    permissions: {
      query: async ({ name }: { name: string }) => {
        if (!permissions) throw new TypeError('Unsupported')
        return { state: permissions[name] }
      },
    },
  })
  return getUserMedia
}

it('reports only the device whose permission is denied', async () => {
  stubDevices({ camera: 'granted', microphone: 'denied' })
  expect(await findBlockedDevices()).toEqual({ camera: false, microphone: true })
  stubDevices({ camera: 'denied', microphone: 'granted' })
  expect(await findBlockedDevices()).toEqual({ camera: true, microphone: false })
})

it('does not prompt again after a dismissed request', async () => {
  const getUserMedia = stubDevices({ camera: 'prompt', microphone: 'prompt' })
  expect(await findBlockedDevices()).toEqual({ camera: true, microphone: true })
  expect(getUserMedia).not.toHaveBeenCalled()
})

it('leaves out an undecided device when another one is certainly blocked', async () => {
  stubDevices({ camera: 'denied', microphone: 'prompt' })
  expect(await findBlockedDevices()).toEqual({ camera: true, microphone: false })
  stubDevices({ camera: 'prompt', microphone: 'granted' })
  expect(await findBlockedDevices()).toEqual({ camera: true, microphone: false })
})

it('reports nothing when both devices work', async () => {
  stubDevices({ camera: 'granted', microphone: 'granted' })
  expect(await findBlockedDevices()).toBeNull()
})

it('finds a missing device, also without permission support', async () => {
  stubDevices({ camera: 'granted', microphone: 'granted' }, ['audio'])
  expect(await findBlockedDevices()).toEqual({ camera: false, microphone: true })
  stubDevices(null, ['video'])
  expect(await findBlockedDevices()).toEqual({ camera: true, microphone: false })
})

it('names the devices to check', () => {
  expect(deviceNames({ camera: true, microphone: false })).toBe('카메라')
  expect(deviceNames({ camera: false, microphone: true })).toBe('마이크')
  expect(deviceNames({ camera: true, microphone: true })).toBe('카메라와 마이크')
})
