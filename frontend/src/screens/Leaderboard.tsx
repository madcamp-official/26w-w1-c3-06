import { useEffect, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import { emotionIcon, emotions } from '../game/emotions'
import { newestWinnersFirst, type Board, type LocalRecord, type PublicRecord, type RecordRepository } from '../services/records'
import { Button } from '../ui/Controls'
import { Stage, stageAsset } from '../ui/Stage'
import { SceneVideo } from '../ui/Video'
import styles from './Leaderboard.module.css'

const shortDate = new Intl.DateTimeFormat('ko-KR', { month: 'long', day: 'numeric' })
const curious = emotions.find(emotion => emotion.name === '궁금')!

function isLocal(row: PublicRecord): row is LocalRecord { return 'gameId' in row }

export function Leaderboard({ repository }: { repository: RecordRepository }) {
  const navigate = useNavigate()
  const { search } = useLocation()
  const [boards, setBoards] = useState<{ device?: Board<LocalRecord>; all?: Board<PublicRecord> }>({})
  const [failed, setFailed] = useState(false)
  const [all, setAll] = useState(false)

  useEffect(() => {
    let active = true
    setFailed(false)
    void (all ? repository.publicBoard().then(board => ({ all: board })) : repository.deviceBoard().then(board => ({ device: board }))).then(
      board => { if (active) setBoards(previous => ({ ...previous, ...board })) },
      () => { if (active) setFailed(true) },
    )
    return () => { active = false }
  }, [all, repository])

  const games = all ? boards.all : boards.device
  const rows: Board<PublicRecord> = newestWinnersFirst<PublicRecord>(games ?? [])
  const podium = rows.slice(0, 3)
  const winners = podium.filter(({ place }) => place === 1).length
  function rowKey(item: PublicRecord, index: number) {
    return isLocal(item) ? `${item.gameId}-${index}` : index
  }

  return (
    <Stage title="리더보드" screen={games && !rows.length ? 'leaderboard-empty' : all ? 'leaderboard-all' : 'leaderboard-local'}>
      <header className={styles.header}>
        <h1>리더보드</h1>
        <div className={styles.tabs} role="group" aria-label="기록 범위">
          <button type="button" data-sound="tab" aria-pressed={!all} onClick={() => setAll(false)}>이 컴퓨터</button>
          <button type="button" data-sound="tab" aria-pressed={all} onClick={() => setAll(true)}>전체</button>
        </div>
        <Button tone="raised" size="compact" data-sound="back" onClick={() => navigate({ pathname: '/', search })}>처음으로</Button>
      </header>
      {!games && !failed && <p className={styles.empty} role="status">기록을 불러오고 있습니다.</p>}
      {failed && <p className={styles.empty} role="status">기록을 불러오지 못했습니다.</p>}
      {games && !rows.length && <section className={styles.empty}>
        <img src={emotionIcon(curious)} width="200" height="200" alt="" />
        <h2>아직 기록이 없습니다</h2>
        <p>게임을 끝까지 마치면 이곳에 순위가 나타납니다.</p>
        <Button onClick={() => navigate({ pathname: '/', search })}>게임 시작</Button>
      </section>}
      {!!rows.length && (
        <div className={styles.content}>
          <section className={styles.podium} data-winners={winners} aria-label="시상대">
            {podium.map(({ item, place }, index) => {
              const local = isLocal(item) ? item : null
              const body = (
                <>
                  <div className={styles.podiumVideo}>
                    {local ? <SceneVideo label={`${item.name}의 최고점 영상`} scene={local.best ?? undefined} /> : <img src={item.emotion ? emotionIcon(item.emotion) : '/favicon.svg'} alt={item.emotion?.name ?? ''} />}
                  </div>
                  <div className={styles.podiumMeta} data-long={item.name.length > 5}>
                    <img src={stageAsset(`podium-${place}`)} alt="" />
                    <span className="sr-only">{place}위</span>
                    <strong>{item.name}</strong><b>{item.total}점</b>
                    <p>{item.line}</p>
                    <time dateTime={new Date(item.completedAt).toISOString()}>{shortDate.format(item.completedAt)}</time>
                  </div>
                </>
              )
              return local
                ? <Link key={rowKey(item, index)} className={styles.podiumEntry} data-slot={index} data-place={place} to={{ pathname: `/leaderboard/${local.gameId}`, search }}>{body}</Link>
                : <article key={rowKey(item, index)} className={styles.podiumEntry} data-slot={index} data-place={place}>{body}</article>
            })}
          </section>
          <ol className={styles.list} aria-label="4번째 기록부터" tabIndex={all && rows.length > 3 ? 0 : undefined}>
            {rows.slice(3).map(({ item, place }, index) => {
              const body = <><b>{place}위</b><strong>{item.name}</strong><span>{item.line} · {shortDate.format(item.completedAt)}</span><b>{item.total}점</b></>
              return <li key={rowKey(item, index)}>
                {isLocal(item)
                  ? <Link className={styles.row} to={{ pathname: `/leaderboard/${item.gameId}`, search }}>{body}</Link>
                  : <div className={styles.row}>{body}</div>}
              </li>
            })}
          </ol>
        </div>
      )}
    </Stage>
  )
}
