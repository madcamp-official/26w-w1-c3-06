import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { ConfigError, loadConfig } from '../src/config.js'

const VALID_ENV: NodeJS.ProcessEnv = {
  DATABASE_URL: 'postgresql://postgres:postgres@127.0.0.1:5432/actor_party',
  MEDIA_URL_SECRET: 'a'.repeat(32),
}

describe('loadConfig', () => {
  it('applies defaults when only required env vars are provided', () => {
    const config = loadConfig({ ...VALID_ENV })

    expect(config).toEqual({
      databaseUrl: VALID_ENV.DATABASE_URL,
      port: 3000,
      host: '0.0.0.0',
      mediaDir: path.resolve('./data/media'),
      mediaUrlSecret: VALID_ENV.MEDIA_URL_SECRET,
      scorer: 'mock',
      geminiApiKey: undefined,
      geminiModel: 'gemini-4-hydrogen',
      geminiSamples: 1,
      publicLeaderboardIncludeMock: false,
      dailyScoringLimit: 500,
      trustProxy: false,
      trustCfConnectingIp: false,
    })
  })

  it('parses valid explicit overrides including postgres:// URLs and trust proxy hops', () => {
    const config = loadConfig({
      DATABASE_URL: 'postgres://user:pass@localhost:5432/db',
      PORT: '8080',
      HOST: '127.0.0.1',
      MEDIA_DIR: './tmp/uploads',
      MEDIA_URL_SECRET: 's'.repeat(64),
      SCORER: 'mock',
      PUBLIC_LEADERBOARD_INCLUDE_MOCK: 'true',
      DAILY_SCORING_LIMIT: '120',
      TRUST_PROXY: '2',
      TRUST_CF_CONNECTING_IP: 'true',
    })

    expect(config).toEqual({
      databaseUrl: 'postgres://user:pass@localhost:5432/db',
      port: 8080,
      host: '127.0.0.1',
      mediaDir: path.resolve('./tmp/uploads'),
      mediaUrlSecret: 's'.repeat(64),
      scorer: 'mock',
      geminiApiKey: undefined,
      geminiModel: 'gemini-4-hydrogen',
      geminiSamples: 1,
      publicLeaderboardIncludeMock: true,
      dailyScoringLimit: 120,
      trustProxy: 2,
      trustCfConnectingIp: true,
    })

    expect(
      loadConfig({ ...VALID_ENV, PORT: '0', TRUST_PROXY: 'true', TRUST_CF_CONNECTING_IP: 'false' }),
    ).toMatchObject({
      port: 0,
      trustProxy: true,
      trustCfConnectingIp: false,
    })
  })

  it('rejects missing or invalid DATABASE_URL', () => {
    expect(() => loadConfig({ MEDIA_URL_SECRET: 'a'.repeat(32) })).toThrow(ConfigError)
    expect(() => loadConfig({ ...VALID_ENV, DATABASE_URL: '' })).toThrow(ConfigError)
    expect(() =>
      loadConfig({ ...VALID_ENV, DATABASE_URL: 'mysql://localhost:3306/db' }),
    ).toThrow(ConfigError)
  })

  it('rejects missing, short, or whitespace-only MEDIA_URL_SECRET', () => {
    expect(() => loadConfig({ DATABASE_URL: VALID_ENV.DATABASE_URL })).toThrow(ConfigError)
    expect(() => loadConfig({ ...VALID_ENV, MEDIA_URL_SECRET: 'a'.repeat(31) })).toThrow(ConfigError)
    expect(() => loadConfig({ ...VALID_ENV, MEDIA_URL_SECRET: ' '.repeat(32) })).toThrow(
      ConfigError,
    )
  })

  it('supports SCORER=gemini with GEMINI_API_KEY and optional GEMINI_MODEL', () => {
    const defaultModel = loadConfig({
      ...VALID_ENV,
      SCORER: 'gemini',
      GEMINI_API_KEY: '  test-key-123  ',
    })
    expect(defaultModel.scorer).toBe('gemini')
    expect(defaultModel.geminiApiKey).toBe('test-key-123')
    expect(defaultModel.geminiModel).toBe('gemini-4-hydrogen')

    const customModel = loadConfig({
      ...VALID_ENV,
      SCORER: 'gemini',
      GEMINI_API_KEY: 'test-key-123',
      GEMINI_MODEL: 'gemini-3.5-flash-lite',
    })
    expect(customModel.geminiModel).toBe('gemini-3.5-flash-lite')

    const emptyModel = loadConfig({
      ...VALID_ENV,
      SCORER: 'gemini',
      GEMINI_API_KEY: 'test-key-123',
      GEMINI_MODEL: '',
    })
    expect(emptyModel.geminiModel).toBe('gemini-4-hydrogen')

    const mockWithEmptyKey = loadConfig({
      ...VALID_ENV,
      SCORER: 'mock',
      GEMINI_API_KEY: '',
      GEMINI_MODEL: '',
    })
    expect(mockWithEmptyKey.scorer).toBe('mock')
    expect(mockWithEmptyKey.geminiApiKey).toBeUndefined()
    expect(mockWithEmptyKey.geminiModel).toBe('gemini-4-hydrogen')
  })

  it('rejects SCORER=gemini without non-empty GEMINI_API_KEY and invalid SCORER or GEMINI_MODEL', () => {
    expect(() => loadConfig({ ...VALID_ENV, SCORER: 'gemini' })).toThrow(ConfigError)
    expect(() => loadConfig({ ...VALID_ENV, SCORER: 'gemini', GEMINI_API_KEY: '' })).toThrow(
      ConfigError,
    )
    expect(() => loadConfig({ ...VALID_ENV, SCORER: 'gemini', GEMINI_API_KEY: '   ' })).toThrow(
      ConfigError,
    )
    expect(() => loadConfig({ ...VALID_ENV, SCORER: '' })).toThrow(ConfigError)
    expect(() => loadConfig({ ...VALID_ENV, SCORER: 'MOCK' })).toThrow(ConfigError)
    expect(() => loadConfig({ ...VALID_ENV, SCORER: 'GEMINI' })).toThrow(ConfigError)
    expect(() => loadConfig({ ...VALID_ENV, SCORER: 'openai' })).toThrow(ConfigError)
    expect(() =>
      loadConfig({
        ...VALID_ENV,
        SCORER: 'gemini',
        GEMINI_API_KEY: 'k',
        GEMINI_MODEL: '../evil',
      }),
    ).toThrow(ConfigError)
  })

  it('supports GEMINI_SAMPLES default 1, "1", "3", and rejects invalid values', () => {
    expect(loadConfig({ ...VALID_ENV }).geminiSamples).toBe(1)
    expect(loadConfig({ ...VALID_ENV, GEMINI_SAMPLES: '1' }).geminiSamples).toBe(1)
    expect(loadConfig({ ...VALID_ENV, GEMINI_SAMPLES: '3' }).geminiSamples).toBe(3)

    for (const invalid of ['', '0', '2', '4', ' 3 ', 'abc']) {
      expect(
        () => loadConfig({ ...VALID_ENV, GEMINI_SAMPLES: invalid }),
        `GEMINI_SAMPLES=${JSON.stringify(invalid)}`,
      ).toThrow(ConfigError)
    }
  })

  it('rejects invalid booleans, ports, limits, hosts, and trust proxy values', () => {
    expect(() => loadConfig({ ...VALID_ENV, PUBLIC_LEADERBOARD_INCLUDE_MOCK: '1' })).toThrow(
      ConfigError,
    )
    expect(() => loadConfig({ ...VALID_ENV, PUBLIC_LEADERBOARD_INCLUDE_MOCK: 'TRUE' })).toThrow(
      ConfigError,
    )
    expect(() => loadConfig({ ...VALID_ENV, PUBLIC_LEADERBOARD_INCLUDE_MOCK: '' })).toThrow(
      ConfigError,
    )

    expect(() => loadConfig({ ...VALID_ENV, PORT: '-1' })).toThrow(ConfigError)
    expect(() => loadConfig({ ...VALID_ENV, PORT: '65536' })).toThrow(ConfigError)
    expect(() => loadConfig({ ...VALID_ENV, PORT: '3000.5' })).toThrow(ConfigError)
    expect(() => loadConfig({ ...VALID_ENV, PORT: '' })).toThrow(ConfigError)

    expect(() => loadConfig({ ...VALID_ENV, DAILY_SCORING_LIMIT: '0' })).toThrow(ConfigError)
    expect(() => loadConfig({ ...VALID_ENV, DAILY_SCORING_LIMIT: '-10' })).toThrow(ConfigError)
    expect(() => loadConfig({ ...VALID_ENV, DAILY_SCORING_LIMIT: 'abc' })).toThrow(ConfigError)

    expect(() => loadConfig({ ...VALID_ENV, TRUST_PROXY: '-1' })).toThrow(ConfigError)
    expect(() => loadConfig({ ...VALID_ENV, TRUST_PROXY: 'yes' })).toThrow(ConfigError)
    expect(() => loadConfig({ ...VALID_ENV, TRUST_PROXY: '' })).toThrow(ConfigError)

    expect(() => loadConfig({ ...VALID_ENV, TRUST_CF_CONNECTING_IP: '1' })).toThrow(ConfigError)
    expect(() => loadConfig({ ...VALID_ENV, TRUST_CF_CONNECTING_IP: 'TRUE' })).toThrow(ConfigError)
    expect(() => loadConfig({ ...VALID_ENV, TRUST_CF_CONNECTING_IP: 'yes' })).toThrow(ConfigError)
    expect(() => loadConfig({ ...VALID_ENV, TRUST_CF_CONNECTING_IP: '' })).toThrow(ConfigError)

    expect(() => loadConfig({ ...VALID_ENV, HOST: '   ' })).toThrow(ConfigError)
    expect(() => loadConfig({ ...VALID_ENV, MEDIA_DIR: '   ' })).toThrow(ConfigError)
  })
})
