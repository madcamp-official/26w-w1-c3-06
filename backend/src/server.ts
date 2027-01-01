import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { FastifyServerOptions } from 'fastify'
import { buildApp } from './app.js'
import { loadConfig } from './config.js'
import { runMigrations } from './db/migrate.js'
import { createPool } from './db/pool.js'

export interface StartServerOptions {
  readonly env?: NodeJS.ProcessEnv
  readonly logger?: FastifyServerOptions['logger']
}

export interface StartedServer {
  readonly address: string
  close(): Promise<void>
}

export async function startServer(options: StartServerOptions = {}): Promise<StartedServer> {
  const config = loadConfig(options.env)
  const pool = createPool(config.databaseUrl)
  let shuttingDown = false
  let handleSignal: ((signal: NodeJS.Signals) => void) | null = null

  let closeResources = async (): Promise<void> => {
    await pool.end()
  }

  try {
    await runMigrations(pool)

    const { app, scoringQueue, storage } = buildApp({ config, pool, logger: options.logger })

    closeResources = async (): Promise<void> => {
      if (handleSignal) {
        process.off('SIGINT', handleSignal)
        process.off('SIGTERM', handleSignal)
        handleSignal = null
      }
      let firstError: unknown
      try {
        await app.close()
      } catch (err) {
        firstError ??= err
      }
      try {
        await scoringQueue.shutdown()
      } catch (err) {
        firstError ??= err
      }
      try {
        await pool.end()
      } catch (err) {
        firstError ??= err
      }
      if (firstError !== undefined) {
        throw firstError
      }
    }

    handleSignal = (signal: NodeJS.Signals): void => {
      if (shuttingDown) {
        return
      }
      shuttingDown = true
      app.log.info({ signal }, 'Shutting down server')
      closeResources()
        .then(() => {
          process.exit(0)
        })
        .catch((err: unknown) => {
          app.log.error({ err }, 'Error during graceful shutdown')
          process.exit(1)
        })
    }

    process.once('SIGINT', handleSignal)
    process.once('SIGTERM', handleSignal)

    const cleanedTemps = await storage.cleanupStaleTemps()
    if (cleanedTemps > 0) {
      app.log.info({ cleanedTemps }, 'Cleaned stale temporary media files')
    }

    const cleanedOrphanGameDirs = await storage.cleanupOrphanGameDirs(async (candidateIds) => {
      if (candidateIds.length === 0) {
        return new Set()
      }
      const result = await pool.query<{ id: string }>(
        'SELECT id FROM games WHERE id = ANY($1::uuid[])',
        [candidateIds],
      )
      return new Set(result.rows.map((row) => row.id.toLowerCase()))
    })
    if (cleanedOrphanGameDirs > 0) {
      app.log.info({ cleanedOrphanGameDirs }, 'Cleaned orphaned game media directories')
    }

    await scoringQueue.recoverPending()
    const address = await app.listen({ host: config.host, port: config.port })
    return {
      address,
      close: closeResources,
    }
  } catch (err) {
    await closeResources().catch(() => undefined)
    throw err
  }
}

const isEntrypoint =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href

if (isEntrypoint) {
  startServer().catch((err: unknown) => {
    console.error(err)
    process.exitCode = 1
  })
}
