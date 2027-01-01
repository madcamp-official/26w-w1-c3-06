import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  computeNumericStats,
  formatEvalSummaryTable,
  runEvaluation,
  type EvalRecord,
} from '../scripts/eval-gemini.js'
import type { GeminiEvaluation } from '../src/scoring/gemini-score.js'
import { makeWebmPayload } from './helpers/api.js'

const TEST_API_KEY = 'eval-secret-key-987654'

function makeEvalResponse(scoreLevel: number, comment: string) {
  const evaluation: GeminiEvaluation = {
    faceVisible: true,
    faceEvidence: '명확한 표정 변화',
    delivery: 'speech',
    voiceEvidence: '뚜렷한 억양 변화',
    perceived: '기쁨',
    faceRelation: 'match',
    voiceRelation: 'match',
    faceFit: scoreLevel,
    faceClarity: scoreLevel,
    faceControl: scoreLevel,
    voiceFit: scoreLevel,
    voiceDynamics: scoreLevel,
    harmony: scoreLevel,
    immersion: scoreLevel,
    comment,
  }
  return {
    candidates: [
      {
        content: { parts: [{ text: JSON.stringify(evaluation) }] },
        finishReason: 'STOP',
      },
    ],
    usageMetadata: {
      promptTokenCount: 1000,
      candidatesTokenCount: 120,
      thoughtsTokenCount: 40,
      totalTokenCount: 1160,
    },
    modelVersion: 'gemini-4-hydrogen-001',
  }
}

describe('eval-gemini measurement tool', () => {
  let tempDir: string

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'actor-party-eval-cli-'))
  })

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true })
  })

  it('computes mean, stdDev, min, max, and range accurately', () => {
    expect(computeNumericStats([])).toBeNull()
    expect(computeNumericStats([80])).toEqual({
      count: 1,
      mean: 80,
      stdDev: 0,
      min: 80,
      max: 80,
      range: 0,
    })
    const stats = computeNumericStats([60, 80, 100])
    expect(stats?.mean).toBe(80)
    expect(stats?.min).toBe(60)
    expect(stats?.max).toBe(100)
    expect(stats?.range).toBe(40)
    expect(stats?.stdDev).toBeCloseTo(16.3299, 3)
  })

  it('runs repeated evaluations via local fake HTTP server with bounded concurrency <= 4 and writes JSONL without leaking API key', async () => {
    await writeFile(path.join(tempDir, 'clip-a.webm'), makeWebmPayload(64))
    await writeFile(path.join(tempDir, 'clip-b.webm'), makeWebmPayload(64))

    const manifestPath = path.join(tempDir, 'manifest.json')
    await writeFile(
      manifestPath,
      JSON.stringify([
        {
          id: 'match:clip-a:기쁨',
          group: 'match',
          videoPath: 'clip-a.webm',
          line: 'Kids are talking by the door.',
          emotion: '기쁨',
        },
        {
          id: 'mismatch:clip-b:슬픔',
          group: 'mismatch',
          videoPath: 'clip-b.webm',
          line: 'Kids are talking by the door.',
          emotion: '슬픔',
        },
      ]),
      'utf8',
    )

    let inFlight = 0
    let peakConcurrency = 0
    let callCounter = 0

    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => chunks.push(c))
      req.on('end', () => {
        inFlight += 1
        peakConcurrency = Math.max(peakConcurrency, inFlight)
        callCounter += 1
        const scoreLevel = callCounter % 2 === 0 ? 4 : 3
        setTimeout(() => {
          inFlight -= 1
          res.statusCode = 200
          res.setHeader('content-type', 'application/json')
          res.end(JSON.stringify(makeEvalResponse(scoreLevel, '표정이 살아 있어요.')))
        }, 20)
      })
    })

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address()
    if (!addr || typeof addr === 'string') {
      throw new Error('Failed to bind fake server')
    }
    const baseUrl = `http://127.0.0.1:${addr.port}`

    const outPath = path.join(tempDir, 'results.jsonl')
    try {
      await expect(
        runEvaluation({
          inputPath: manifestPath,
          outputPath: outPath,
          apiKey: TEST_API_KEY,
          model: 'gemini-3.5-flash-lite',
          runs: 1,
          concurrency: 5,
          timeoutMs: 5000,
          maxRetries: 0,
          retryDelayMs: 0,
          baseUrl,
        }),
      ).rejects.toThrow('concurrency')

      const summary = await runEvaluation({
        inputPath: manifestPath,
        outputPath: outPath,
        apiKey: TEST_API_KEY,
        model: 'gemini-3.5-flash-lite',
        runs: 2,
        concurrency: 2,
        timeoutMs: 5000,
        maxRetries: 0,
        retryDelayMs: 0,
        baseUrl,
      })

      expect(peakConcurrency).toBeLessThanOrEqual(2)
      expect(summary.totalCalls).toBe(4)
      expect(summary.okCalls).toBe(4)
      expect(summary.errorCalls).toBe(0)
      expect(summary.totalTokens).toBe(4 * 1160)
      expect(summary.items).toHaveLength(2)

      const jsonlRaw = await readFile(outPath, 'utf8')
      expect(jsonlRaw).not.toContain(TEST_API_KEY)
      const records = jsonlRaw
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as EvalRecord)
      expect(records).toHaveLength(4)
      for (const rec of records) {
        expect(rec.status).toBe('ok')
        if (rec.status === 'ok') {
          expect(rec.model).toBe('gemini-3.5-flash-lite')
          expect(rec.promptVersion).toBe('gemini-v2')
          expect(rec.usage.totalTokenCount).toBe(1160)
          expect(rec.weighted.score).toBeGreaterThan(0)
        }
      }

      const table = formatEvalSummaryTable(summary)
      expect(table).toContain('match:clip-a:기쁨')
      expect(table).toContain('mismatch:clip-b:슬픔')
      expect(table).toContain('Group Summary:')
    } finally {
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())))
    }
  })
})
