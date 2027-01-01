import path from 'node:path'

export interface AppConfig {
  readonly databaseUrl: string
  readonly port: number
  readonly host: string
  readonly mediaDir: string
  readonly mediaUrlSecret: string
  readonly scorer: 'mock'
  readonly publicLeaderboardIncludeMock: boolean
  readonly dailyScoringLimit: number
  readonly trustProxy: boolean | number
  readonly trustCfConnectingIp: boolean
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ConfigError'
  }
}

const STRICT_NON_NEGATIVE_INT = /^\d+$/

function parseDatabaseUrl(raw: string | undefined): string {
  const value = raw?.trim()
  if (!value) {
    throw new ConfigError('DATABASE_URL is required')
  }
  if (!value.startsWith('postgres://') && !value.startsWith('postgresql://')) {
    throw new ConfigError('DATABASE_URL must start with postgres:// or postgresql://')
  }
  try {
    new URL(value)
  } catch {
    throw new ConfigError('DATABASE_URL must be a valid PostgreSQL connection URL')
  }
  return value
}

function parsePort(raw: string | undefined): number {
  if (raw === undefined) {
    return 3000
  }
  if (!STRICT_NON_NEGATIVE_INT.test(raw)) {
    throw new ConfigError('PORT must be an integer between 0 and 65535')
  }
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value < 0 || value > 65535) {
    throw new ConfigError('PORT must be an integer between 0 and 65535')
  }
  return value
}

function parseHost(raw: string | undefined): string {
  if (raw === undefined) {
    return '0.0.0.0'
  }
  const value = raw.trim()
  if (value.length === 0) {
    throw new ConfigError('HOST must be a non-empty string')
  }
  return value
}

function parseMediaDir(raw: string | undefined): string {
  const value = raw === undefined ? './data/media' : raw.trim()
  if (value.length === 0) {
    throw new ConfigError('MEDIA_DIR must be a non-empty path')
  }
  return path.resolve(value)
}

function parseMediaUrlSecret(raw: string | undefined): string {
  if (raw === undefined || raw.trim().length < 32) {
    throw new ConfigError('MEDIA_URL_SECRET is required and must be at least 32 characters')
  }
  return raw
}

function parseScorer(raw: string | undefined): 'mock' {
  if (raw === undefined) {
    return 'mock'
  }
  if (raw !== 'mock') {
    throw new ConfigError(`SCORER must be "mock" (received ${JSON.stringify(raw)})`)
  }
  return 'mock'
}

function parseStrictBoolean(name: string, raw: string | undefined, defaultValue: boolean): boolean {
  if (raw === undefined) {
    return defaultValue
  }
  if (raw === 'true') {
    return true
  }
  if (raw === 'false') {
    return false
  }
  throw new ConfigError(`${name} must be "true" or "false"`)
}

function parseDailyScoringLimit(raw: string | undefined): number {
  if (raw === undefined) {
    return 500
  }
  if (!STRICT_NON_NEGATIVE_INT.test(raw)) {
    throw new ConfigError('DAILY_SCORING_LIMIT must be a positive integer >= 1')
  }
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new ConfigError('DAILY_SCORING_LIMIT must be a positive integer >= 1')
  }
  return value
}

function parseTrustProxy(raw: string | undefined): boolean | number {
  if (raw === undefined) {
    return false
  }
  if (raw === 'true') {
    return true
  }
  if (raw === 'false') {
    return false
  }
  if (STRICT_NON_NEGATIVE_INT.test(raw)) {
    const value = Number(raw)
    if (Number.isSafeInteger(value)) {
      return value
    }
  }
  throw new ConfigError('TRUST_PROXY must be "true", "false", or a non-negative integer')
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  return {
    databaseUrl: parseDatabaseUrl(env.DATABASE_URL),
    port: parsePort(env.PORT),
    host: parseHost(env.HOST),
    mediaDir: parseMediaDir(env.MEDIA_DIR),
    mediaUrlSecret: parseMediaUrlSecret(env.MEDIA_URL_SECRET),
    scorer: parseScorer(env.SCORER),
    publicLeaderboardIncludeMock: parseStrictBoolean(
      'PUBLIC_LEADERBOARD_INCLUDE_MOCK',
      env.PUBLIC_LEADERBOARD_INCLUDE_MOCK,
      false,
    ),
    dailyScoringLimit: parseDailyScoringLimit(env.DAILY_SCORING_LIMIT),
    trustProxy: parseTrustProxy(env.TRUST_PROXY),
    trustCfConnectingIp: parseStrictBoolean(
      'TRUST_CF_CONNECTING_IP',
      env.TRUST_CF_CONNECTING_IP,
      false,
    ),
  }
}
