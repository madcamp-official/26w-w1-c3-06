import type { FastifyInstance } from 'fastify'
import { generateDeviceToken, hashDeviceToken } from '../auth.js'
import { createDeviceResponseSchema } from '../contracts.js'
import { enforceRateLimit, resolveClientIp, type RouteContext } from './context.js'

export function registerDeviceRoutes(app: FastifyInstance, ctx: RouteContext): void {
  app.post('/api/devices', async (request, reply) => {
    enforceRateLimit(ctx, 'devices:ip', resolveClientIp(request, ctx.config.trustCfConnectingIp))

    const token = generateDeviceToken()
    const tokenHash = hashDeviceToken(token)
    await ctx.pool.query('INSERT INTO devices (token_hash) VALUES ($1)', [tokenHash])

    const body = createDeviceResponseSchema.parse({ token })
    return reply.status(201).send(body)
  })
}
