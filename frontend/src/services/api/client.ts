const tokenKey = 'actor-party-device'

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly retryAfterMs?: number) {
    super(message)
    this.name = 'ApiError'
  }
}

interface RequestOptions {
  method?: 'GET' | 'HEAD' | 'POST' | 'PUT' | 'DELETE'
  json?: unknown
  form?: FormData
  signal?: AbortSignal
  /** Public endpoints must not register a device. */
  anonymous?: boolean
  /** Reads the response as a file instead of JSON. */
  binary?: boolean
}

export type ApiClient = ReturnType<typeof createApiClient>

type TokenStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

export function createApiClient({ base = '/api', send = (input, init) => fetch(input, init), storage }: {
  base?: string
  send?: typeof fetch
  storage?: TokenStore
} = {}) {
  let token: Promise<string> | undefined
  // A blocked storage still allows one session; the device is then forgotten on reload.
  const store = () => storage ?? window.localStorage
  const remembered = () => { try { return store().getItem(tokenKey) } catch { return null } }

  async function call(path: string, { method = 'GET', json, form, signal, binary }: RequestOptions, bearer?: string) {
    const headers = new Headers()
    if (bearer) headers.set('Authorization', `Bearer ${bearer}`)
    if (json !== undefined) headers.set('Content-Type', 'application/json')
    const response = await send(`${base}${path}`, { method, headers, signal, body: form ?? (json === undefined ? undefined : JSON.stringify(json)) })
    if (!response.ok) {
      const body = await response.json().catch(() => null) as { error?: { code?: string; message?: string } } | null
      const wait = Number(response.headers.get('Retry-After'))
      throw new ApiError(response.status, body?.error?.code ?? 'UNKNOWN', body?.error?.message ?? response.statusText, wait > 0 ? wait * 1000 : undefined)
    }
    if (binary) return await response.blob() as unknown
    return method === 'HEAD' || response.status === 204 ? undefined : await response.json() as unknown
  }

  function device(): Promise<string> {
    token ??= (async () => {
      const saved = remembered()
      if (saved) return saved
      const created = await call('/devices', { method: 'POST' }) as { token: string }
      try { store().setItem(tokenKey, created.token) } catch { /* Keep the token in memory. */ }
      return created.token
    })().catch(error => {
      token = undefined
      throw error
    })
    return token
  }

  return {
    base,
    async request<T>(path: string, options: RequestOptions = {}): Promise<T> {
      return await call(path, options, options.anonymous ? undefined : await device()) as T
    },
  }
}
