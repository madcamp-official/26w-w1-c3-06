import { createApiClient } from './api/client'
import { localServices } from './local'
import { serverServices } from './server'
import type { Services } from './types'

const { VITE_API_MODE, VITE_SHARE_API } = import.meta.env

/**
 * VITE_API_MODE=server plays against the API. Without it, everything stays in this browser.
 * VITE_SHARE_API=true also enables links and QR codes, once the server has the share endpoints.
 */
export const services: Services = VITE_API_MODE === 'server'
  ? serverServices(createApiClient(), { sharing: VITE_SHARE_API === 'true' })
  : localServices
