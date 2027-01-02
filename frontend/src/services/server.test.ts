import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { emotions } from '../game/emotions'
import { ApiError, type ApiClient } from './api/client'
import type { ApiGame, ApiPerformance } from './api/types'
import { rateScene } from './scoring'
import { serverServices } from './server'

const actors = [{ id: 'a', name: '지우' }, { id: 'b', name: '하람' }]
const start = { id: 'game', line: '사딸라!', emotions: emotions.slice(0, 4), actors }
const take = { gameId: 'game', actorId: 'a', round: 1, line: start.line, emotion: emotions[1] }
const performance = (change: Partial<ApiPerformance> = {}): ApiPerformance => ({
  id: 'p', playerId: 'a', roundNo: 2, status: 'pending', score: null, comment: null, hasVideo: true, ...change,
})
const game = (performances: ApiPerformance[], change: Partial<ApiGame> = {}): ApiGame => ({
  id: 'game', status: 'playing', line: start.line, emotions: start.emotions.map(item => item.name),
  createdAt: '2027-01-01T00:00:00Z', completedAt: null,
  players: [{ ...actors[0], performances }, { ...actors[1], performances: [] }], ...change,
})

function connect(answer: (path: string, method: string, options: Parameters<ApiClient['request']>[1]) => unknown) {
  const request = vi.fn(async (path: string, options: Parameters<ApiClient['request']>[1] = {}) => answer(path, options.method ?? 'GET', options))
  return { request, ...serverServices({ base: '/api', request: request as unknown as ApiClient['request'] }) }
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

it('creates the game once, uploads a plain MIME type, and waits for the score', async () => {
  let polls = 0
  const { request, scoring } = connect((path, method, options) => {
    if (path === '/games' && method === 'POST') return {}
    if (method === 'PUT') {
      expect(path).toBe('/games/game/players/a/rounds/2')
      expect((options?.form?.get('video') as File).type).toBe('video/webm')
      return performance()
    }
    return game([++polls < 2 ? performance({ status: 'scoring' }) : performance({ status: 'scored', score: 87, comment: '좋아요' })])
  })
  await scoring.begin?.(start)
  const result = scoring.score({ ...take, video: new Blob(['x'], { type: 'video/webm;codecs=vp8,opus' }) }, new AbortController().signal)
  await vi.advanceTimersByTimeAsync(3000)
  await expect(result).resolves.toEqual({ score: 87, comment: '좋아요' })
  const posts = request.mock.calls.filter(([path]) => path === '/games')
  expect(posts).toHaveLength(1)
  expect(posts[0][1]?.json).toMatchObject({ players: actors, emotions: start.emotions.map(item => item.name) })
})

it('keeps waiting for a score that needs a second attempt on the server', async () => {
  const startedAt = Date.now()
  const { scoring } = connect((path, method) => {
    if (path === '/games') return {}
    if (method === 'PUT') return performance()
    return game([Date.now() - startedAt < 65_000 ? performance({ status: 'scoring' }) : performance({ status: 'scored', score: 91, comment: '좋아요' })])
  })
  await scoring.begin?.(start)
  const result = rateScene(scoring, { ...take, video: new Blob(['x'], { type: 'video/webm' }) }, new AbortController().signal)
  await vi.advanceTimersByTimeAsync(70_000)
  await expect(result).resolves.toMatchObject({ score: 91 })
})

it('creates the game again with the next take after a failed start', async () => {
  let online = false
  const { scoring } = connect((path, method) => {
    if (path === '/games') {
      if (!online) throw new TypeError('offline')
      return {}
    }
    return method === 'PUT' ? performance({ status: 'scored', score: 70, comment: '' }) : undefined
  })
  const begin = expect(scoring.begin?.(start)).rejects.toThrow('offline')
  await vi.advanceTimersByTimeAsync(5000)
  await begin
  online = true
  await expect(scoring.score({ ...take, video: new Blob(['x'], { type: 'video/mp4' }) }, new AbortController().signal)).resolves.toMatchObject({ score: 70 })
})

it('does not repeat a request that the server refused', async () => {
  const { request, scoring } = connect(() => { throw new ApiError(400, 'VALIDATION_ERROR', 'players') })
  await expect(scoring.begin?.(start)).rejects.toThrow('players')
  expect(request).toHaveBeenCalledTimes(1)
})

it('asks for a rescore when a retried take had already failed', async () => {
  let rescored = 0
  const { scoring } = connect((path, method) => {
    if (path === '/games') return {}
    if (path.endsWith('/rescore')) return void rescored++
    return method === 'PUT' ? performance({ status: 'failed' }) : game([performance({ status: 'scored', score: 64, comment: '' })])
  })
  await scoring.begin?.(start)
  const result = scoring.score({ ...take, video: new Blob(['x'], { type: 'video/webm' }) }, new AbortController().signal)
  await vi.advanceTimersByTimeAsync(2000)
  await expect(result).resolves.toMatchObject({ score: 64 })
  expect(rescored).toBe(1)
})

it('reports a take that fails again, and a game that cannot close yet', async () => {
  const { scoring, records } = connect((path, method) => {
    if (path === '/games' || path.endsWith('/rescore')) return {}
    return method === 'PUT' ? performance({ status: 'failed' }) : game([performance({ status: 'failed' })])
  })
  await scoring.begin?.(start)
  const result = expect(scoring.score({ ...take, video: new Blob(['x'], { type: 'video/webm' }) }, new AbortController().signal)).rejects.toThrow()
  await vi.advanceTimersByTimeAsync(2000)
  await result
  await expect(records.save({ id: 'game', line: '', actors, scenes: [], completedAt: 0 })).rejects.toThrow()
})

it('maps server games and leaderboards to the shapes that the screens use', async () => {
  const { records } = connect((path, _method, options) => {
    if (path.startsWith('/leaderboard?scope=device')) return { items: [{ rank: 1, gameId: 'game', playerId: 'a', name: '지우', totalScore: 300, line: '사딸라!', completedAt: '2027-01-01T00:00:00Z', bestPerformanceId: 'p', bestEmotion: '기쁨' }] }
    if (path.startsWith('/leaderboard?scope=all')) {
      expect(options?.anonymous).toBe(true)
      return { items: [{ rank: 1, name: '지우', totalScore: 300, line: '사딸라!', completedAt: '2027-01-01T00:00:00Z' }] }
    }
    if (path === '/performances/p/video') return { url: '/api/media/signed' }
    if (path === '/games/none') throw new ApiError(404, 'NOT_FOUND', 'missing')
    return game([performance({ status: 'scored', score: 87, comment: '좋아요' })], { completedAt: '2027-01-01T01:00:00Z' })
  })
  const [row] = await records.deviceBoard()
  expect(row).toMatchObject({ place: 1, item: { gameId: 'game', total: 300, emotion: { name: '기쁨' } } })
  expect((await records.publicBoard())[0].item).toMatchObject({ name: '지우', emotion: null })
  const record = await records.get('game')
  expect(record?.scenes).toMatchObject([{ actorId: 'a', round: 1, rating: { score: 87 } }])
  const video = record?.scenes[0].video
  expect(video && 'url' in video ? await video.url() : null).toBe('/api/media/signed')
  await expect(records.get('none')).resolves.toBeUndefined()
})

it('drops a stalled upload, sends it again, and does not repeat one that arrived', async () => {
  let uploads = 0
  const { scoring } = connect((path, method, options) => {
    if (path === '/games' || path.endsWith('/rescore')) return {}
    if (method !== 'PUT') return game([performance(uploads === 2 ? { status: 'failed' } : {})])
    if (++uploads > 1) return performance()
    return new Promise((_, reject) => { options?.signal?.addEventListener('abort', () => reject(options.signal?.reason)) })
  })
  await scoring.begin?.(start)
  const send = () => scoring.score({ ...take, video: new Blob(['x'], { type: 'video/webm' }) }, new AbortController().signal)
  const first = expect(send()).rejects.toThrow('could not score')
  await vi.advanceTimersByTimeAsync(14_000)
  expect(uploads).toBe(1)
  await vi.advanceTimersByTimeAsync(4000)
  await first
  const second = expect(send()).rejects.toThrow('could not score')
  await vi.advanceTimersByTimeAsync(3000)
  await second
  expect(uploads).toBe(2)
})
