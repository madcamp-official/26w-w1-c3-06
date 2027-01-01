import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { Pool } from 'pg'
import { createPool } from './pool.js'

const MIGRATION_LOCK_ID = 842190371

const DEFAULT_MIGRATIONS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../migrations',
)

function compareAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

export async function runMigrations(
  pool: Pool,
  migrationsDir: string = DEFAULT_MIGRATIONS_DIR,
): Promise<string[]> {
  const client = await pool.connect()
  let locked = false
  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_ID])
    locked = true

    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `)

    const existing = await client.query<{ filename: string }>(
      'SELECT filename FROM schema_migrations',
    )
    const appliedSet = new Set(existing.rows.map((row) => row.filename))

    const entries = await readdir(migrationsDir, { withFileTypes: true })
    const files = entries
      .filter((entry) => entry.isFile() && entry.name.endsWith('.sql'))
      .map((entry) => entry.name)
      .sort(compareAscii)

    const newlyApplied: string[] = []
    for (const filename of files) {
      if (appliedSet.has(filename)) {
        continue
      }
      const sql = await readFile(path.join(migrationsDir, filename), 'utf8')
      await client.query('BEGIN')
      try {
        await client.query(sql)
        await client.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [filename])
        await client.query('COMMIT')
        newlyApplied.push(filename)
      } catch (err) {
        await client.query('ROLLBACK')
        throw err
      }
    }

    return newlyApplied
  } finally {
    let unlockFailed = false
    if (locked) {
      await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_ID]).catch(() => {
        unlockFailed = true
      })
    }
    client.release(unlockFailed)
  }
}

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL?.trim()
  if (!databaseUrl || (!databaseUrl.startsWith('postgres://') && !databaseUrl.startsWith('postgresql://'))) {
    throw new Error('DATABASE_URL must be set to a postgres:// or postgresql:// connection URL')
  }

  const pool = createPool(databaseUrl)
  try {
    const applied = await runMigrations(pool)
    if (applied.length === 0) {
      console.log('Migrations up to date.')
    } else {
      console.log(`Applied ${applied.length} migration(s): ${applied.join(', ')}`)
    }
  } finally {
    await pool.end()
  }
}

const isEntrypoint =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href

if (isEntrypoint) {
  main().catch((err: unknown) => {
    console.error(err)
    process.exitCode = 1
  })
}
