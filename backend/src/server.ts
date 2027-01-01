import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { buildApp } from './app.js'
import { loadConfig } from './config.js'
import { runMigrations } from './db/migrate.js'
import { createPool } from './db/pool.js'

export async function startServer(): Promise<void> {
  const config = loadConfig()
  const pool = createPool(config.databaseUrl)
  let shuttingDown = false

  let closeResources = async (): Promise<void> => {
    await pool.end()
  }

  try {
    await runMigrations(pool)

    const { app, scoringQueue } = buildApp({ config, pool })

    closeResources = async (): Promise<void> => {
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

    const handleSignal = (signal: NodeJS.Signals): void => {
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

    await scoringQueue.recoverPending()
    await app.listen({ host: config.host, port: config.port })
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
