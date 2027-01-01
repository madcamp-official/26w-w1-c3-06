import { useEffect, useState } from 'react'
import { Navigate, useLocation, useNavigate, useParams } from 'react-router'
import type { GameRecord } from '../game/machine'
import { actorResults, rank } from '../game/results'
import type { RecordRepository } from '../services/records'
import { Button, Modal } from '../ui/Controls'
import { Stage } from '../ui/Stage'
import { ActorCard } from './Results'
import resultStyles from './Results.module.css'
import styles from './RecordDetail.module.css'

const date = new Intl.DateTimeFormat('ko-KR', { month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' })

export function RecordDetail({ repository }: { repository: RecordRepository }) {
  const { id } = useParams()
  const navigate = useNavigate()
  const { search } = useLocation()
  const [record, setRecord] = useState<GameRecord | null | undefined>(undefined)
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let active = true
    void repository.get(id ?? '').then(
      value => { if (active) setRecord(value ?? null) },
      () => { if (active) setRecord(null) },
    )
    return () => { active = false }
  }, [id, repository])

  if (record === null) return <Navigate to={{ pathname: '/leaderboard', search }} replace />
  if (!record) return <Stage title="기록 상세" screen="detail"><p className={resultStyles.scroll} role="status">기록을 불러오고 있습니다.</p></Stage>
  const standings = rank(actorResults(record).sort((a, b) => a.lastTake - b.lastTake), result => result.total)
  const close = () => { if (!busy) setConfirm(false) }

  async function remove(gameId: string) {
    if (busy) return
    setBusy(true)
    setFailed(false)
    try {
      await repository.remove(gameId)
      navigate({ pathname: '/leaderboard', search }, { replace: true })
    } catch {
      setFailed(true)
      setBusy(false)
    }
  }

  return (
    <Stage title={confirm ? '기록 삭제' : '기록 상세'} screen={confirm ? 'delete-confirm' : 'detail'}>
      <div className={resultStyles.scroll} role="region" aria-label="게임 기록" tabIndex={0}>
        <header className={styles.header}>
          <div>
            <h1>{record.line}</h1>
            <p>{date.format(record.completedAt)} · {record.actors.map(actor => actor.name).join(', ')}</p>
          </div>
          <div className={styles.actions}>
            <Button size="compact" tone="raised" onClick={() => navigate({ pathname: '/leaderboard', search })}>목록으로</Button>
            <Button size="compact" tone="raised" onClick={() => setConfirm(true)}>삭제</Button>
          </div>
        </header>
        {standings.map(({ item, place }) => <ActorCard key={item.actor.id} result={item} place={place} playable />)}
      </div>
      <Modal open={confirm} title="이 게임의 기록을 삭제할까요?" onClose={close} compact>
        <p className={styles.warning}>배우 {record.actors.length}명의 점수와 영상이 모두 삭제되며,<br />삭제한 기록은 되돌릴 수 없습니다.</p>
        {failed && <p role="alert">기록을 삭제하지 못했습니다.</p>}
        <div className={styles.modalActions}>
          <Button tone="light" disabled={busy} onClick={close}>취소</Button>
          <Button tone="violet" disabled={busy} onClick={() => { void remove(record.id) }}>삭제</Button>
        </div>
      </Modal>
    </Stage>
  )
}
