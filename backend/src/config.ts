import path from 'node:path'
import type { ScorerKind } from './contracts.js'
import {
  DEFAULT_GEMINI_MODEL,
  DEFAULT_GEMINI_SAMPLES,
  type GeminiSamples,
} from './scoring/gemini-scorer.js'

export interface AppConfig {
  readonly databaseUrl: string
  readonly port: number
  readonly host: string
  readonly mediaDir: string
  readonly mediaUrlSecret: string
  readonly scorer: ScorerKind
  readonly geminiApiKey: string | undefined
  readonly geminiModel: string
  readonly geminiSamples: GeminiSamples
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
const VALID_GEMINI_MODEL = /^[a-zA-Z0-9._-]+$/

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

function parseScorer(raw: string | undefined): ScorerKind {
  if (raw === undefined) {
    return 'mock'
  }
  if (raw === 'mock' || raw === 'gemini') {
    return raw
  }
  throw new ConfigError(`SCORER must be "mock" or "gemini" (received ${JSON.stringify(raw)})`)
}

function parseGeminiApiKey(raw: string | undefined, scorer: ScorerKind): string | undefined {
  const trimmed = raw?.trim()
  const key = trimmed && trimmed.length > 0 ? trimmed : undefined
  if (scorer === 'gemini' && key === undefined) {
    throw new ConfigError('GEMINI_API_KEY is required when SCORER is "gemini"')
  }
  return key
}

function parseGeminiModel(raw: string | undefined): string {
  if (raw === undefined || raw.trim().length === 0) {
    return DEFAULT_GEMINI_MODEL
  }
  const value = raw.trim()
  if (!VALID_GEMINI_MODEL.test(value)) {
    throw new ConfigError('GEMINI_MODEL must contain only letters, digits, ".", "_", or "-"')
  }
  return value
}

function parseGeminiSamples(raw: string | undefined): GeminiSamples {
  if (raw === undefined) {
    return DEFAULT_GEMINI_SAMPLES
  }
  if (raw === '1') {
    return 1
  }
  if (raw === '3') {
    return 3
  }
  throw new ConfigError('GEMINI_SAMPLES must be "1" or "3"')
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
  const scorer = parseScorer(env.SCORER)
  return {
    databaseUrl: parseDatabaseUrl(env.DATABASE_URL),
    port: parsePort(env.PORT),
    host: parseHost(env.HOST),
    mediaDir: parseMediaDir(env.MEDIA_DIR),
    mediaUrlSecret: parseMediaUrlSecret(env.MEDIA_URL_SECRET),
    scorer,
    geminiApiKey: parseGeminiApiKey(env.GEMINI_API_KEY, scorer),
    geminiModel: parseGeminiModel(env.GEMINI_MODEL),
    geminiSamples: parseGeminiSamples(env.GEMINI_SAMPLES),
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
