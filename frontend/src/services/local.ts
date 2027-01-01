import { indexedDbRecords } from './records'
import { mockScoringService } from './scoring'
import type { Services } from './types'

/** Plays without a server: random scores, and recordings kept in this browser. */
export const localServices: Services = { scoring: mockScoringService, records: indexedDbRecords }
