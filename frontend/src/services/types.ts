import type { RecordRepository } from './records'
import type { ScoringService } from './scoring'
import type { ShareService } from './share'

/** Everything the screens need from outside the browser tab. */
export interface Services {
  scoring: ScoringService
  records: RecordRepository
  /** Absent until the server can publish games and photos. */
  share?: ShareService
}
