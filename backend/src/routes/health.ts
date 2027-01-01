import type { FastifyInstance } from 'fastify'
import { healthResponseSchema } from '../contracts.js'
import { AppError } from '../errors.js'
import type { RouteContext } from './context.js'

export function registerHealthRoutes(app: FastifyInstance, ctx: RouteContext): void {
  app.get('/api/health', async (request, reply) => {
    try {
      await ctx.pool.query('SELECT 1')
    } catch (err) {
      request.log.error({ err }, 'Database health check failed')
      throw new AppError(503, 'SERVICE_UNAVAILABLE', 'Database connection failed')
    }

    const body = healthResponseSchema.parse({ status: 'ok', db: 'ok' })
    return reply.status(200).send(body)
  })
}
