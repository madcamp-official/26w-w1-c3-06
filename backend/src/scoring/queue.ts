import type { Pool } from 'pg'
import type { MediaStorage } from '../media/storage.js'
import type { VideoMime } from '../media/validation.js'
import { finalizeGameIfReady } from './finalize.js'
import { computeWeightedScore, ScorerError, type Scorer, type WeightedScore } from './scorer.js'

const DEFAULT_MAX_CONCURRENCY = 4
const DEFAULT_TIMEOUT_MS = 10_000
const DEFAULT_MAX_RETRIES = 1
const DEFAULT_RETRY_DELAY_MS = 0

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(new Error(typeof signal.reason === 'string' ? signal.reason : 'Aborted'))
  }
  if (ms <= 0) {
    return Promise.resolve()
  }
  return new Promise((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(new Error(typeof signal.reason === 'string' ? signal.reason : 'Aborted'))
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    timer.unref?.()
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

export interface ScoringQueueLogger {
  warn(obj: unknown, msg?: string): void
  error(obj: unknown, msg?: string): void
}

export interface ScoringQueueOptions {
  readonly pool: Pool
  readonly storage: MediaStorage
  readonly scorer: Scorer
  readonly maxConcurrency?: number
  readonly timeoutMs?: number
  readonly maxRetries?: number
  readonly retryDelayMs?: number
  readonly logger?: ScoringQueueLogger
}

interface ClaimedPerformanceRow {
  readonly id: string
  readonly game_id: string
  readonly line: string
  readonly emotion: string
  readonly video_path: string
  readonly video_mime: VideoMime
}

interface ActiveTask {
  readonly gameId: string
  readonly controller: AbortController
}

export class ScoringQueue {
  private readonly pool: Pool
  private readonly storage: MediaStorage
  private readonly scorer: Scorer
  private readonly maxConcurrency: number
  private readonly timeoutMs: number
  private readonly maxRetries: number
  private readonly retryDelayMs: number
  private readonly logger?: ScoringQueueLogger

  private readonly pendingQueue: string[] = []
  private readonly pendingSet = new Set<string>()
  private readonly pendingGameIds = new Map<string, string>()
  private readonly activeIds = new Set<string>()
  private readonly activeTasks = new Map<string, ActiveTask>()
  private readonly requeueAfterActive = new Map<string, string | undefined>()
  private readonly inFlightPromises = new Set<Promise<void>>()
  private readonly idleWaiters: Array<() => void> = []
  private shuttingDown = false

  constructor(options: ScoringQueueOptions) {
    this.pool = options.pool
    this.storage = options.storage
    this.scorer = options.scorer
    this.maxConcurrency = Math.max(1, options.maxConcurrency ?? DEFAULT_MAX_CONCURRENCY)
    this.timeoutMs = Math.max(1, options.timeoutMs ?? DEFAULT_TIMEOUT_MS)
    this.maxRetries = Math.max(0, options.maxRetries ?? DEFAULT_MAX_RETRIES)
    this.retryDelayMs = Math.max(0, options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS)
    this.logger = options.logger
  }

  enqueue(performanceId: string, gameId?: string): void {
    if (this.shuttingDown) {
      return
    }
    if (this.pendingSet.has(performanceId)) {
      if (gameId) {
        this.pendingGameIds.set(performanceId, gameId)
      }
      return
    }
    if (this.activeIds.has(performanceId)) {
      this.requeueAfterActive.set(
        performanceId,
        gameId ?? this.requeueAfterActive.get(performanceId),
      )
      return
    }
    this.pendingQueue.push(performanceId)
    this.pendingSet.add(performanceId)
    if (gameId) {
      this.pendingGameIds.set(performanceId, gameId)
    }
    this.pump()
  }

  cancelGame(gameId: string): void {
    for (let i = this.pendingQueue.length - 1; i >= 0; i--) {
      const perfId = this.pendingQueue[i]
      if (perfId && this.pendingGameIds.get(perfId) === gameId) {
        this.pendingQueue.splice(i, 1)
        this.pendingSet.delete(perfId)
        this.pendingGameIds.delete(perfId)
      }
    }

    for (const [perfId, queuedGameId] of this.requeueAfterActive) {
      if (queuedGameId === gameId || this.activeTasks.get(perfId)?.gameId === gameId) {
        this.requeueAfterActive.delete(perfId)
      }
    }

    for (const task of this.activeTasks.values()) {
      if (task.gameId === gameId) {
        task.controller.abort('game_deleted')
      }
    }

    this.notifyIdleIfNeeded()
  }

  async recoverPending(): Promise<number> {
    await this.pool.query(
      `UPDATE performances
       SET status = 'pending'
       WHERE status = 'scoring'
         AND video_path IS NOT NULL`,
    )

    const readyGames = await this.pool.query<{ id: string }>(
      `SELECT g.id
       FROM games g
       JOIN players pl ON pl.game_id = g.id
       JOIN performances pf ON pf.player_id = pl.id
       WHERE g.status = 'playing'
         AND pf.status = 'scored'
       GROUP BY g.id, g.player_count
       HAVING COUNT(pf.id) = g.player_count * 4`,
    )

    for (const game of readyGames.rows) {
      const client = await this.pool.connect()
      try {
        await client.query('BEGIN')
        await finalizeGameIfReady(client, game.id)
        await client.query('COMMIT')
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined)
        throw err
      } finally {
        client.release()
      }
    }

    const pendingRows = await this.pool.query<{ id: string; game_id: string }>(
      `SELECT pf.id, pl.game_id
       FROM performances pf
       JOIN players pl ON pl.id = pf.player_id
       WHERE pf.status = 'pending'
         AND pf.video_path IS NOT NULL
       ORDER BY pf.created_at ASC`,
    )

    for (const row of pendingRows.rows) {
      this.enqueue(row.id, row.game_id)
    }

    return pendingRows.rows.length
  }

  waitForIdle(): Promise<void> {
    if (this.activeIds.size === 0 && this.pendingQueue.length === 0) {
      return Promise.resolve()
    }
    return new Promise((resolve) => {
      this.idleWaiters.push(resolve)
    })
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true
    this.pendingQueue.length = 0
    this.pendingSet.clear()
    this.pendingGameIds.clear()
    this.requeueAfterActive.clear()

    for (const task of this.activeTasks.values()) {
      task.controller.abort('shutdown')
    }

    await Promise.allSettled([...this.inFlightPromises])
    this.notifyIdleIfNeeded()
  }

  private pump(): void {
    while (
      !this.shuttingDown &&
      this.activeIds.size < this.maxConcurrency &&
      this.pendingQueue.length > 0
    ) {
      const performanceId = this.pendingQueue.shift()
      if (!performanceId) {
        break
      }
      this.pendingSet.delete(performanceId)
      this.pendingGameIds.delete(performanceId)
      this.activeIds.add(performanceId)

      const taskPromise = this.processOne(performanceId).finally(() => {
        this.activeIds.delete(performanceId)
        this.inFlightPromises.delete(taskPromise)
        if (!this.shuttingDown && this.requeueAfterActive.has(performanceId)) {
          const requeuedGameId = this.requeueAfterActive.get(performanceId)
          this.requeueAfterActive.delete(performanceId)
          this.enqueue(performanceId, requeuedGameId)
        } else {
          this.pump()
        }
        this.notifyIdleIfNeeded()
      })
      this.inFlightPromises.add(taskPromise)
    }
  }

  private notifyIdleIfNeeded(): void {
    if (this.activeIds.size > 0 || this.pendingQueue.length > 0) {
      return
    }
    while (this.idleWaiters.length > 0) {
      const resolve = this.idleWaiters.shift()
      resolve?.()
    }
  }

  private async processOne(performanceId: string): Promise<void> {
    try {
      const claimResult = await this.pool.query<ClaimedPerformanceRow>(
        `UPDATE performances pf
         SET status = 'scoring'
         FROM players pl
         JOIN games g ON g.id = pl.game_id
         WHERE pf.id = $1
           AND pf.player_id = pl.id
           AND pf.status = 'pending'
           AND pf.video_path IS NOT NULL
         RETURNING
           pf.id,
           pl.game_id,
           g.line,
           g.emotions[pf.round_no] AS emotion,
           pf.video_path,
           pf.video_mime`,
        [performanceId],
      )

      const claimed = claimResult.rows[0]
      if (!claimed || this.shuttingDown) {
        return
      }

      const taskController = new AbortController()
      this.activeTasks.set(performanceId, {
        gameId: claimed.game_id,
        controller: taskController,
      })

      try {
        await this.executeClaimed(claimed, taskController)
      } finally {
        this.activeTasks.delete(performanceId)
      }
    } catch (err) {
      this.logger?.error({ performanceId, err }, 'Unexpected error while processing scoring job')
    }
  }

  private async executeClaimed(
    claimed: ClaimedPerformanceRow,
    taskController: AbortController,
  ): Promise<void> {
    const startedAt = Date.now()
    let videoPath: string
    try {
      videoPath = this.storage.resolvePath(claimed.video_path)
    } catch (err) {
      this.logger?.warn(
        { performanceId: claimed.id, gameId: claimed.game_id, err },
        'Invalid video path for performance',
      )
      await this.markFailed(claimed.id, startedAt)
      return
    }

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      if (this.shuttingDown || taskController.signal.aborted) {
        return
      }

      const attemptController = new AbortController()
      let timeoutId: NodeJS.Timeout | undefined
      let onTaskAbort: (() => void) | undefined
      let shouldRetry = false

      try {
        const scorerPromise = Promise.resolve().then(() =>
          this.scorer.score(
            {
              videoPath,
              videoMime: claimed.video_mime,
              line: claimed.line,
              emotion: claimed.emotion,
            },
            attemptController.signal,
          ),
        )
        scorerPromise.catch(() => undefined)

        const abortOrTimeoutPromise = new Promise<never>((_resolve, reject) => {
          onTaskAbort = (): void => {
            const reason: unknown = taskController.signal.reason
            attemptController.abort(reason)
            reject(new Error(typeof reason === 'string' ? reason : 'Scoring aborted'))
          }
          taskController.signal.addEventListener('abort', onTaskAbort, { once: true })

          if (taskController.signal.aborted) {
            onTaskAbort()
            return
          }

          timeoutId = setTimeout(() => {
            attemptController.abort('timeout')
            reject(new Error(`Scoring attempt timed out after ${this.timeoutMs}ms`))
          }, this.timeoutMs)
          timeoutId.unref?.()
        })

        const raw = await Promise.race([scorerPromise, abortOrTimeoutPromise])
        const weighted = computeWeightedScore(raw)

        if (this.shuttingDown || taskController.signal.aborted) {
          return
        }

        await this.persistScored(claimed.id, claimed.game_id, weighted, startedAt)
        return
      } catch (err) {
        if (
          this.shuttingDown ||
          taskController.signal.reason === 'shutdown' ||
          taskController.signal.reason === 'game_deleted'
        ) {
          return
        }

        const isRetryable = !(err instanceof ScorerError) || err.retryable

        this.logger?.warn(
          {
            performanceId: claimed.id,
            gameId: claimed.game_id,
            attempt: attempt + 1,
            retryable: isRetryable,
            err,
          },
          'Scoring attempt failed',
        )

        if (!isRetryable || attempt >= this.maxRetries) {
          await this.markFailed(claimed.id, startedAt)
          return
        }

        shouldRetry = true
      } finally {
        if (timeoutId !== undefined) {
          clearTimeout(timeoutId)
        }
        if (onTaskAbort !== undefined) {
          taskController.signal.removeEventListener('abort', onTaskAbort)
        }
      }

      if (shouldRetry && this.retryDelayMs > 0) {
        try {
          await sleepAbortable(this.retryDelayMs, taskController.signal)
        } catch {
          return
        }
      }
    }
  }

  private async persistScored(
    performanceId: string,
    gameId: string,
    weighted: WeightedScore,
    startedAt: number,
  ): Promise<void> {
    const durationMs = Math.max(0, Date.now() - startedAt)
    const client = await this.pool.connect()
    try {
      await client.query('BEGIN')
      const lockResult = await client.query<{ id: string }>(
        'SELECT id FROM games WHERE id = $1 FOR UPDATE',
        [gameId],
      )
      if (lockResult.rows.length === 0) {
        await client.query('COMMIT')
        return
      }

      const updateResult = await client.query<{ id: string }>(
        `UPDATE performances
         SET status = 'scored',
             face_score = $2,
             voice_score = $3,
             acting_score = $4,
             comment = $5,
             model = $6,
             prompt_version = $7,
             scoring_duration_ms = $8,
             scored_at = now()
         WHERE id = $1
           AND status = 'scoring'
         RETURNING id`,
        [
          performanceId,
          weighted.faceScore,
          weighted.voiceScore,
          weighted.actingScore,
          weighted.comment,
          weighted.model,
          weighted.promptVersion,
          durationMs,
        ],
      )

      if (updateResult.rows.length > 0) {
        await finalizeGameIfReady(client, gameId)
      }

      await client.query('COMMIT')
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined)
      throw err
    } finally {
      client.release()
    }
  }

  private async markFailed(performanceId: string, startedAt: number): Promise<void> {
    const durationMs = Math.max(0, Date.now() - startedAt)
    await this.pool.query(
      `UPDATE performances
       SET status = 'failed',
           scoring_duration_ms = $2
       WHERE id = $1
         AND status = 'scoring'`,
      [performanceId, durationMs],
    )
  }
}
