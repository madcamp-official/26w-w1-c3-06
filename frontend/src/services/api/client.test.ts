import { expect, it, vi } from 'vitest'
import { ApiError, createApiClient } from './client'

function memory(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> {
  const values = new Map<string, string>()
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => { values.set(key, value) }, removeItem: key => { values.delete(key) } }
}
const reply = (body: unknown, status = 200, headers = {}) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers })

it('registers one device for concurrent requests and reuses it later', async () => {
  const send = vi.fn(async (url: RequestInfo | URL) => url === '/api/devices' ? reply({ token: 'device' }, 201) : reply({}))
  const storage = memory()
  const client = createApiClient({ send, storage })
  await Promise.all([client.request('/games/1'), client.request('/games/2')])
  await createApiClient({ send, storage }).request('/games/3')
  expect(send.mock.calls.filter(([url]) => url === '/api/devices')).toHaveLength(1)
  const init = send.mock.calls.at(-1)?.at(1) as unknown as RequestInit
  expect(new Headers(init.headers).get('Authorization')).toBe('Bearer device')
})

it('reads public data without registering a device', async () => {
  const send = vi.fn(async () => reply({ items: [] }))
  await createApiClient({ send, storage: memory() }).request('/leaderboard?scope=all', { anonymous: true })
  expect(send).toHaveBeenCalledTimes(1)
})

it('exposes the server error code and the wait before a retry', async () => {
  const send = async () => reply({ error: { code: 'RATE_LIMITED', message: 'slow down' } }, 429, { 'Retry-After': '3' })
  const error = await createApiClient({ send, storage: memory() }).request('/leaderboard', { anonymous: true }).catch(caught => caught)
  expect(error).toBeInstanceOf(ApiError)
  expect(error).toMatchObject({ status: 429, code: 'RATE_LIMITED', retryAfterMs: 3000 })
})
