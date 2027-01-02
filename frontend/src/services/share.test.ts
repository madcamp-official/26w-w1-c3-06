import { expect, it, vi } from 'vitest'
import { ApiError, type ApiClient } from './api/client'
import { serverShare } from './share'
import { serverServices } from './server'

it('publishes addresses and opens shared games without a device', async () => {
  vi.stubGlobal('window', { location: { origin: 'https://example.com' } })
  const request = vi.fn(async (path: string, options?: { anonymous?: boolean }) => {
    if (path.startsWith('/shared/')) expect(options?.anonymous).toBe(true)
    if (path === '/games/g/share') return { token: '7k2m9' }
    if (path === '/games/g/photos') return { token: 'photo' }
    if (path === '/shared/games/gone') throw new ApiError(404, 'NOT_FOUND', '')
    return {
      id: 'g', status: 'completed', line: '사딸라!', emotions: ['기쁨', '설렘', '황홀', '응원'], createdAt: '2027-01-01T00:00:00Z', completedAt: '2027-01-01T00:00:00Z',
      players: [{ id: 'a', name: '지우', performances: [{ id: 'p', playerId: 'a', roundNo: 1, status: 'scored', score: 90, comment: '', hasVideo: true, videoUrl: '/media/p' }] }],
    }
  })
  const client = { base: '/api', request: request as unknown as ApiClient['request'] }
  expect(serverServices(client).share).toBeUndefined()
  const share = serverServices(client, { sharing: true }).share!
  await expect(share.publishGame('g')).resolves.toBe('https://example.com/game/7k2m9')
  await expect(share.publishPhoto('g', new Blob(['x'], { type: 'image/jpeg' }))).resolves.toBe('https://example.com/photo/photo')
  const video = (await share.openGame('7k2m9'))?.scenes[0].video
  expect(video && 'url' in video ? await video.url() : null).toBe('/media/p')
  await expect(share.openGame('gone')).resolves.toBeNull()
  vi.unstubAllGlobals()
})

it.each([['image/gif', 'gif'], ['image/jpeg', 'jpg']])('uploads %s with the matching filename and type', async (type, extension) => {
  const request = vi.fn(async (_path: string, options: { form: FormData }) => {
    expect(options.form.get('photo')).toMatchObject({ name: `photo.${extension}`, type })
    return { token: 'photo' }
  })
  const client = { base: '/api', request: request as unknown as ApiClient['request'] }
  const share = serverServices(client, { sharing: true }).share!
  vi.stubGlobal('window', { location: { origin: 'https://example.com' } })
  try {
    await expect(share.publishPhoto('g', new Blob(['x'], { type }))).resolves.toBe('https://example.com/photo/photo')
    expect(request).toHaveBeenCalledOnce()
  } finally {
    vi.unstubAllGlobals()
  }
})

it('adds a named MP4 to a photo upload and discovers and fetches it anonymously', async () => {
  const missing = new ApiError(404, 'NOT_FOUND', '')
  const video = new Blob(['mp4'], { type: 'video/mp4' })
  const signal = new AbortController().signal
  const request = vi.fn()
    .mockResolvedValueOnce({ token: 'photo-token' })
    .mockRejectedValueOnce(missing)
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce(video)
  const share = serverShare({ base: '/api', request }, vi.fn(), () => 'https://example.com')
  const photo = new Blob(['gif'], { type: 'image/gif' })
  await expect(share.publishPhoto('game', photo, video, signal)).resolves.toBe('https://example.com/photo/photo-token')
  const form: FormData = request.mock.calls[0][1].form
  expect(form.get('photo')).toMatchObject({ name: 'photo.gif', type: 'image/gif' })
  expect(form.get('video')).toMatchObject({ name: 'video.mp4', type: 'video/mp4' })
  await expect(share.findPhotoVideo('photo-token', signal)).resolves.toBeNull()
  await expect(share.findPhotoVideo('photo-token', signal)).resolves.toBe('/api/shared/photos/photo-token/video')
  await expect(share.loadPhotoVideo('photo-token', signal)).resolves.toBe(video)
  expect(request).toHaveBeenNthCalledWith(3, '/shared/photos/photo-token/video', { method: 'HEAD', anonymous: true, signal })
  expect(request).toHaveBeenNthCalledWith(4, '/shared/photos/photo-token/video', { binary: true, anonymous: true, signal })
})
