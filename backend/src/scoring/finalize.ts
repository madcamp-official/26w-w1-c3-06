import type { PoolClient } from 'pg'

interface LockedGameRow {
  readonly id: string
  readonly player_count: number
  readonly status: 'playing' | 'completed'
}

export async function finalizeGameIfReady(client: PoolClient, gameId: string): Promise<boolean> {
  const gameResult = await client.query<LockedGameRow>(
    `SELECT id, player_count, status
     FROM games
     WHERE id = $1
     FOR UPDATE`,
    [gameId],
  )
  const game = gameResult.rows[0]
  if (!game || game.status !== 'playing') {
    return false
  }

  const countResult = await client.query<{ scored_count: number }>(
    `SELECT COUNT(*)::int AS scored_count
     FROM performances pf
     JOIN players pl ON pl.id = pf.player_id
     WHERE pl.game_id = $1
       AND pf.status = 'scored'`,
    [gameId],
  )
  const scoredCount = countResult.rows[0]?.scored_count ?? 0
  if (scoredCount !== game.player_count * 4) {
    return false
  }

  await client.query(
    `WITH player_totals AS (
       SELECT
         pl.id AS player_id,
         SUM(pf.score)::smallint AS total_score
       FROM players pl
       JOIN performances pf ON pf.player_id = pl.id
       WHERE pl.game_id = $1
         AND pf.status = 'scored'
       GROUP BY pl.id
     ),
     ranked AS (
       SELECT
         player_id,
         total_score,
         RANK() OVER (ORDER BY total_score DESC)::smallint AS final_rank
       FROM player_totals
     )
     UPDATE players pl
     SET
       total_score = ranked.total_score,
       final_rank = ranked.final_rank
     FROM ranked
     WHERE pl.id = ranked.player_id`,
    [gameId],
  )

  await client.query(
    `UPDATE games
     SET status = 'completed',
         completed_at = now()
     WHERE id = $1
       AND status = 'playing'`,
    [gameId],
  )

  return true
}
