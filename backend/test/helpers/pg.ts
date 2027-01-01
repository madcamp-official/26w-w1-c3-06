import { execFile as execFileCallback } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { access, constants, mkdir, mkdtemp, rm } from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import type { Pool } from 'pg'
import { runMigrations } from '../../src/db/migrate.js'
import { createPool } from '../../src/db/pool.js'

const execFile = promisify(execFileCallback)

const EXTRA_PG_BIN_DIRS = [
  '/opt/homebrew/bin',
  '/usr/local/bin',
  '/opt/homebrew/opt/postgresql@17/bin',
  '/opt/homebrew/opt/postgresql@16/bin',
  '/opt/homebrew/opt/postgresql@15/bin',
  '/opt/homebrew/opt/postgresql@14/bin',
  '/usr/lib/postgresql/17/bin',
  '/usr/lib/postgresql/16/bin',
  '/usr/lib/postgresql/15/bin',
  '/usr/lib/postgresql/14/bin',
]

export interface TestDatabase {
  readonly databaseUrl: string
  readonly pool: Pool
  close(): Promise<void>
}

export interface CreateTestDatabaseOptions {
  readonly migrate?: boolean
}

async function isExecutable(filePath: string): Promise<boolean> {
  try {
    await access(filePath, constants.X_OK)
    return true
  } catch {
    return false
  }
}

async function findPostgresBinary(name: 'initdb' | 'pg_ctl'): Promise<string> {
  const pathDirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean)
  const searchDirs = [...new Set([...pathDirs, ...EXTRA_PG_BIN_DIRS])]
  for (const dir of searchDirs) {
    const candidate = path.join(dir, name)
    if (await isExecutable(candidate)) {
      return candidate
    }
  }
  throw new Error(
    `Could not find PostgreSQL binary "${name}". Set TEST_DATABASE_URL or install PostgreSQL locally.`,
  )
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') {
        server.close(() => reject(new Error('Failed to allocate a free TCP port')))
        return
      }
      const { port } = address
      server.close((err) => {
        if (err) {
          reject(err)
          return
        }
        resolve(port)
      })
    })
  })
}

async function createIsolatedSchemaDatabase(
  baseDatabaseUrl: string,
  migrate: boolean,
): Promise<TestDatabase> {
  const schema = `test_${randomBytes(8).toString('hex')}`
  const adminPool = createPool(baseDatabaseUrl)
  await adminPool.query(`CREATE SCHEMA "${schema}"`)

  const scopedUrl = new URL(baseDatabaseUrl)
  scopedUrl.searchParams.set('options', `-c search_path=${schema}`)
  const databaseUrl = scopedUrl.toString()
  const pool = createPool(databaseUrl)

  try {
    if (migrate) {
      await runMigrations(pool)
    }
  } catch (err) {
    await pool.end().catch(() => undefined)
    await adminPool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).catch(() => undefined)
    await adminPool.end().catch(() => undefined)
    throw err
  }

  return {
    databaseUrl,
    pool,
    async close() {
      try {
        await pool.end()
      } finally {
        try {
          await adminPool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`)
        } finally {
          await adminPool.end()
        }
      }
    },
  }
}

async function createEphemeralLocalDatabase(migrate: boolean): Promise<TestDatabase> {
  const initdb = await findPostgresBinary('initdb')
  const pgCtl = await findPostgresBinary('pg_ctl')
  const port = await getFreePort()
  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'actor-party-pg-'))
  const dataDir = path.join(tempDir, 'data')
  const socketDir = path.join(tempDir, 'run')
  const logFile = path.join(tempDir, 'postgres.log')
  let started = false
  let pool: Pool | null = null

  const cleanup = async (): Promise<void> => {
    if (pool) {
      await pool.end().catch(() => undefined)
      pool = null
    }
    if (started) {
      await execFile(pgCtl, ['-D', dataDir, '-m', 'immediate', '-w', 'stop']).catch(() => undefined)
      started = false
    }
    await rm(tempDir, { recursive: true, force: true })
  }

  try {
    await mkdir(socketDir, { recursive: true })
    await execFile(initdb, [
      '-D',
      dataDir,
      '-U',
      'postgres',
      '--auth=trust',
      '--no-sync',
      '--encoding=UTF8',
      '--locale=C',
    ])
    await execFile(pgCtl, [
      '-D',
      dataDir,
      '-l',
      logFile,
      '-w',
      '-o',
      `-h 127.0.0.1 -p ${port} -k ${socketDir} -c fsync=off -c synchronous_commit=off -c full_page_writes=off`,
      'start',
    ])
    started = true

    const databaseUrl = `postgresql://postgres@127.0.0.1:${port}/postgres`
    pool = createPool(databaseUrl)
    if (migrate) {
      await runMigrations(pool)
    }

    return {
      databaseUrl,
      pool,
      close: cleanup,
    }
  } catch (err) {
    await cleanup()
    throw err
  }
}

export async function createTestDatabase(
  options: CreateTestDatabaseOptions = {},
): Promise<TestDatabase> {
  const migrate = options.migrate ?? true
  const externalUrl = process.env.TEST_DATABASE_URL?.trim()
  if (externalUrl) {
    return createIsolatedSchemaDatabase(externalUrl, migrate)
  }
  return createEphemeralLocalDatabase(migrate)
}
