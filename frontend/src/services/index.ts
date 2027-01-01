import { createApiClient } from './api/client'
import { localServices } from './local'
import { serverServices } from './server'
import type { Services } from './types'

/** Set VITE_API_MODE=server to play against the API. Without it, everything stays in this browser. */
export const services: Services = import.meta.env.VITE_API_MODE === 'server' ? serverServices(createApiClient()) : localServices
