// Response shapes used by the app. Source of truth: backend/src/contracts.ts and docs/api-spec.md.

export interface ApiPerformance {
  id: string
  playerId: string
  /** 1 to 4. The app counts rounds from 0. */
  roundNo: number
  status: 'pending' | 'scoring' | 'scored' | 'failed'
  score: number | null
  comment: string | null
  hasVideo: boolean
}

export interface ApiGame {
  id: string
  status: 'playing' | 'completed'
  line: string
  emotions: readonly string[]
  createdAt: string
  completedAt: string | null
  players: readonly { id: string; name: string; performances: readonly ApiPerformance[] }[]
}

export interface ApiDeviceRow {
  rank: number
  gameId: string
  playerId: string
  name: string
  totalScore: number
  line: string
  completedAt: string
  bestPerformanceId: string | null
  bestEmotion: string | null
}

export type ApiPublicRow = Pick<ApiDeviceRow, 'rank' | 'name' | 'totalScore' | 'line' | 'completedAt'>
