import { z } from 'zod'

export const GEMINI_DELIVERY_VALUES = ['speech', 'sounds_only', 'silent'] as const
export const GEMINI_RELATION_VALUES = ['match', 'similar', 'different', 'none'] as const

export const GEMINI_PROPERTY_ORDER = [
  'faceVisible',
  'faceEvidence',
  'delivery',
  'voiceEvidence',
  'perceived',
  'faceRelation',
  'voiceRelation',
  'faceFit',
  'faceClarity',
  'faceControl',
  'voiceFit',
  'voiceDynamics',
  'harmony',
  'immersion',
  'comment',
] as const

export const geminiDeliverySchema = z.enum(GEMINI_DELIVERY_VALUES)
export const geminiRelationSchema = z.enum(GEMINI_RELATION_VALUES)

const scoreItemSchema = z.number().int().min(0).max(5)

export const geminiEvaluationSchema = z.object({
  faceVisible: z.boolean(),
  faceEvidence: z.string(),
  delivery: geminiDeliverySchema,
  voiceEvidence: z.string(),
  perceived: z.string(),
  faceRelation: geminiRelationSchema,
  voiceRelation: geminiRelationSchema,
  faceFit: scoreItemSchema,
  faceClarity: scoreItemSchema,
  faceControl: scoreItemSchema,
  voiceFit: scoreItemSchema,
  voiceDynamics: scoreItemSchema,
  harmony: scoreItemSchema,
  immersion: scoreItemSchema,
  comment: z.string().trim().min(1),
})

export type GeminiDelivery = z.infer<typeof geminiDeliverySchema>
export type GeminiRelation = z.infer<typeof geminiRelationSchema>
export type GeminiEvaluation = z.infer<typeof geminiEvaluationSchema>

export const GEMINI_RESPONSE_JSON_SCHEMA = {
  type: 'object',
  properties: {
    faceVisible: { type: 'boolean' },
    faceEvidence: { type: 'string' },
    delivery: { type: 'string', enum: [...GEMINI_DELIVERY_VALUES] },
    voiceEvidence: { type: 'string' },
    perceived: { type: 'string' },
    faceRelation: { type: 'string', enum: [...GEMINI_RELATION_VALUES] },
    voiceRelation: { type: 'string', enum: [...GEMINI_RELATION_VALUES] },
    faceFit: { type: 'integer', minimum: 0, maximum: 5 },
    faceClarity: { type: 'integer', minimum: 0, maximum: 5 },
    faceControl: { type: 'integer', minimum: 0, maximum: 5 },
    voiceFit: { type: 'integer', minimum: 0, maximum: 5 },
    voiceDynamics: { type: 'integer', minimum: 0, maximum: 5 },
    harmony: { type: 'integer', minimum: 0, maximum: 5 },
    immersion: { type: 'integer', minimum: 0, maximum: 5 },
    comment: { type: 'string' },
  },
  required: [...GEMINI_PROPERTY_ORDER],
  propertyOrdering: [...GEMINI_PROPERTY_ORDER],
  additionalProperties: false,
} as const

const RELATION_SCORE_CAP: Record<GeminiRelation, number> = {
  match: 10,
  similar: 8,
  different: 5,
  none: 3,
}

const SOUNDS_ONLY_VOICE_CAP = 6
const MISSING_SINGLE_CHANNEL_ACTING_CAP = 5

export interface ComputedGeminiScores {
  readonly face: number
  readonly voice: number
  readonly acting: number
}

export function computeGeminiScores(evaluation: GeminiEvaluation): ComputedGeminiScores {
  const rawFace =
    ((2 * evaluation.faceFit + 2 * evaluation.faceClarity + evaluation.faceControl) * 10) / 25
  const rawVoice = ((3 * evaluation.voiceFit + 2 * evaluation.voiceDynamics) * 10) / 25
  const rawActing = evaluation.harmony + evaluation.immersion

  const faceCap = RELATION_SCORE_CAP[evaluation.faceRelation]
  const voiceCap = RELATION_SCORE_CAP[evaluation.voiceRelation]
  const bestRelationCap = Math.max(faceCap, voiceCap)

  const face = evaluation.faceVisible ? Math.min(rawFace, faceCap) : 0

  let voice: number
  if (evaluation.delivery === 'silent') {
    voice = 0
  } else if (evaluation.delivery === 'sounds_only') {
    voice = Math.min(rawVoice, voiceCap, SOUNDS_ONLY_VOICE_CAP)
  } else {
    voice = Math.min(rawVoice, voiceCap)
  }

  let acting: number
  const isSilent = evaluation.delivery === 'silent'
  if (!evaluation.faceVisible && isSilent) {
    acting = 0
  } else if (!evaluation.faceVisible || isSilent) {
    acting = Math.min(rawActing, bestRelationCap, MISSING_SINGLE_CHANNEL_ACTING_CAP)
  } else {
    acting = Math.min(rawActing, bestRelationCap)
  }

  return { face, voice, acting }
}
