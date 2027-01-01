import type { RecordRepository } from './records'
import type { ScoringService } from './scoring'

/** Everything the screens need from outside the browser tab. */
export interface Services {
  scoring: ScoringService
  records: RecordRepository
}
