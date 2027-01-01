import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  buildGeminiUserPayload,
  GEMINI_EMOTION_GUIDE_ENTRIES,
  GEMINI_EMOTION_GUIDES,
  GEMINI_PROMPT_VERSION,
  GEMINI_SYSTEM_PROMPT,
} from '../src/scoring/gemini-prompts.js'
import {
  computeGeminiScores,
  GEMINI_PROPERTY_ORDER,
  GEMINI_RESPONSE_JSON_SCHEMA,
  geminiEvaluationSchema,
  type GeminiEvaluation,
} from '../src/scoring/gemini-score.js'
import { computeWeightedScore } from '../src/scoring/scorer.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const FRONTEND_EMOTIONS_PATH = path.resolve(HERE, '../../frontend/src/game/emotions.ts')

function parseFrontendEmotionNames(): string[] {
  const source = readFileSync(FRONTEND_EMOTIONS_PATH, 'utf8')
  const names: string[] = []
  const regex = /\{\s*id:\s*\d+,\s*name:\s*'([^']+)'/g
  let match: RegExpExecArray | null
  while ((match = regex.exec(source)) !== null) {
    if (match[1]) {
      names.push(match[1])
    }
  }
  return names
}

function makeEvaluation(overrides: Partial<GeminiEvaluation> = {}): GeminiEvaluation {
  return {
    faceVisible: true,
    faceEvidence: '눈썹을 찌푸리고 입꼬리가 내려갔다.',
    delivery: 'speech',
    voiceEvidence: '목소리에 힘이 실리고 억양이 강해졌다.',
    perceived: '화남',
    faceRelation: 'match',
    voiceRelation: 'match',
    faceFit: 5,
    faceClarity: 5,
    faceControl: 5,
    voiceFit: 5,
    voiceDynamics: 5,
    harmony: 5,
    immersion: 5,
    comment: '찌푸린 눈썹과 강한 목소리가 인상적이에요.',
    ...overrides,
  }
}

describe('gemini prompts and emotion guide', () => {
  it('defines promptVersion gemini-v2 and non-empty system prompt with section 6 relation guidance', () => {
    expect(GEMINI_PROMPT_VERSION).toBe('gemini-v2')
    expect(GEMINI_SYSTEM_PROMPT).toContain('한국어 연기 대결 게임의 심사위원')
    expect(GEMINI_SYSTEM_PROMPT).toContain('faceVisible')
    expect(GEMINI_SYSTEM_PROMPT).toContain(
      '- none: 주제와 관련된 변화가 하나도 관찰되지 않아 평소 얼굴이나 평소 말투와 구별되지 않는다.',
    )
    expect(GEMINI_SYSTEM_PROMPT).toContain(
      '관계는 방향만 판단하고 세기는 점수에서 판단합니다. 작은 변화라도 주제와 같은 방향이면 none이 아니라 match나 similar를 고르고, 약한 만큼 세부 점수를 1~3으로 매깁니다.',
    )
  })

  it('matches all 58 frontend emotions in exact name and count', () => {
    const frontendNames = parseFrontendEmotionNames()
    const backendNames = GEMINI_EMOTION_GUIDE_ENTRIES.map(([name]) => name)

    expect(frontendNames).toHaveLength(58)
    expect(backendNames).toHaveLength(58)
    expect(GEMINI_EMOTION_GUIDES.size).toBe(58)
    expect(backendNames).toEqual(frontendNames)
    for (const [, guide] of GEMINI_EMOTION_GUIDE_ENTRIES) {
      expect(guide.trim().length).toBeGreaterThan(0)
    }
  })

  it('builds user payload with guide for known emotions and omits guide for unknown emotions', () => {
    const known = buildGeminiUserPayload({ line: '지금 장난해?', emotion: '화남' })
    expect(known).toEqual({
      대사: '지금 장난해?',
      '연기 주제': '화남',
      '연기 기준': '눈썹을 찌푸리고 강하거나 억누른 목소리로 분노를 드러낸다',
    })

    const unknown = buildGeminiUserPayload({ line: '지금 장난해?', emotion: '없는감정' })
    expect(unknown).toEqual({
      대사: '지금 장난해?',
      '연기 주제': '없는감정',
    })
    expect('연기 기준' in unknown).toBe(false)
  })
})

describe('gemini response schema and score calculation', () => {
  it('fixes property order so observations precede scores and comment', () => {
    expect(Object.keys(GEMINI_RESPONSE_JSON_SCHEMA.properties)).toEqual([...GEMINI_PROPERTY_ORDER])
    expect(GEMINI_RESPONSE_JSON_SCHEMA.required).toEqual([...GEMINI_PROPERTY_ORDER])
    expect(GEMINI_RESPONSE_JSON_SCHEMA.propertyOrdering).toEqual([...GEMINI_PROPERTY_ORDER])
    expect(GEMINI_RESPONSE_JSON_SCHEMA.additionalProperties).toBe(false)
  })

  it('validates valid evaluations and rejects out-of-range, non-integer, or empty comment fields', () => {
    const valid = makeEvaluation()
    expect(geminiEvaluationSchema.parse(valid)).toEqual(valid)

    expect(() => geminiEvaluationSchema.parse(makeEvaluation({ faceFit: 6 }))).toThrow()
    expect(() => geminiEvaluationSchema.parse(makeEvaluation({ voiceFit: -1 }))).toThrow()
    expect(() => geminiEvaluationSchema.parse(makeEvaluation({ harmony: 2.5 }))).toThrow()
    expect(() => geminiEvaluationSchema.parse(makeEvaluation({ comment: '   ' }))).toThrow()
    expect(() =>
      geminiEvaluationSchema.parse({ ...valid, delivery: 'whisper' as never }),
    ).toThrow()
    expect(() =>
      geminiEvaluationSchema.parse({ ...valid, faceRelation: 'exact' as never }),
    ).toThrow()
  })

  it('computes exact formulas without caps when faceRelation and voiceRelation match', () => {
    const perfect = computeGeminiScores(makeEvaluation())
    expect(perfect).toEqual({ face: 10, voice: 10, acting: 10 })

    const partial = computeGeminiScores(
      makeEvaluation({
        faceFit: 4,
        faceClarity: 3,
        faceControl: 2,
        voiceFit: 3,
        voiceDynamics: 1,
        harmony: 4,
        immersion: 3,
      }),
    )
    // face = (2*4 + 2*3 + 2) / 25 * 10 = 16/25 * 10 = 6.4
    // voice = (3*3 + 2*1) / 25 * 10 = 11/25 * 10 = 4.4
    // acting = 4 + 3 = 7
    expect(partial).toEqual({ face: 6.4, voice: 4.4, acting: 7 })

    const weighted = computeWeightedScore({
      ...partial,
      comment: '표정과 목소리가 차분해요.',
      model: 'gemini-4-hydrogen',
      promptVersion: GEMINI_PROMPT_VERSION,
    })
    expect(weighted.faceScore).toBe(32)
    expect(weighted.voiceScore).toBe(13)
    expect(weighted.actingScore).toBe(14)
    expect(weighted.score).toBe(59)
  })

  it('applies relation caps (similar<=8, different<=5, none<=3) and uses the better relation for acting', () => {
    const similarAndDifferent = computeGeminiScores(
      makeEvaluation({
        faceRelation: 'similar',
        voiceRelation: 'different',
      }),
    )
    expect(similarAndDifferent).toEqual({ face: 8, voice: 5, acting: 8 })

    const differentAndNone = computeGeminiScores(
      makeEvaluation({
        faceRelation: 'none',
        voiceRelation: 'different',
      }),
    )
    expect(differentAndNone).toEqual({ face: 3, voice: 5, acting: 5 })

    const bothNone = computeGeminiScores(
      makeEvaluation({
        faceRelation: 'none',
        voiceRelation: 'none',
      }),
    )
    expect(bothNone).toEqual({ face: 3, voice: 3, acting: 3 })

    // Scores below the cap are preserved as-is
    const belowCap = computeGeminiScores(
      makeEvaluation({
        faceRelation: 'similar',
        voiceRelation: 'different',
        faceFit: 1,
        faceClarity: 1,
        faceControl: 1,
        voiceFit: 1,
        voiceDynamics: 0,
        harmony: 2,
        immersion: 2,
      }),
    )
    expect(belowCap).toEqual({ face: 2, voice: 1.2, acting: 4 })
  })

  it('applies faceVisible=false, delivery=silent, and delivery=sounds_only caps accurately', () => {
    const hiddenFace = computeGeminiScores(
      makeEvaluation({
        faceVisible: false,
        faceRelation: 'none',
        voiceRelation: 'match',
      }),
    )
    expect(hiddenFace).toEqual({ face: 0, voice: 10, acting: 5 })

    const hiddenFaceAndLowRelation = computeGeminiScores(
      makeEvaluation({
        faceVisible: false,
        faceRelation: 'none',
        voiceRelation: 'none',
      }),
    )
    expect(hiddenFaceAndLowRelation).toEqual({ face: 0, voice: 3, acting: 3 })

    const silent = computeGeminiScores(
      makeEvaluation({
        delivery: 'silent',
        faceRelation: 'match',
        voiceRelation: 'none',
      }),
    )
    expect(silent).toEqual({ face: 10, voice: 0, acting: 5 })

    const hiddenAndSilent = computeGeminiScores(
      makeEvaluation({
        faceVisible: false,
        delivery: 'silent',
        faceRelation: 'match',
        voiceRelation: 'match',
      }),
    )
    expect(hiddenAndSilent).toEqual({ face: 0, voice: 0, acting: 0 })

    const soundsOnlyMatch = computeGeminiScores(
      makeEvaluation({
        delivery: 'sounds_only',
        faceRelation: 'match',
        voiceRelation: 'match',
      }),
    )
    expect(soundsOnlyMatch).toEqual({ face: 10, voice: 6, acting: 10 })

    const soundsOnlyDifferent = computeGeminiScores(
      makeEvaluation({
        delivery: 'sounds_only',
        faceRelation: 'match',
        voiceRelation: 'different',
      }),
    )
    expect(soundsOnlyDifferent).toEqual({ face: 10, voice: 5, acting: 10 })
  })
})
