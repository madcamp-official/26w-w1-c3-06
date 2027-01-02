import type { CSSProperties } from 'react'
import type { GameRecord } from '../game/machine'
import { podium, rank, sceneScore } from '../game/results'
import { Button } from '../ui/Controls'
import { nameSize } from '../ui/nameSize'
import { Stage, stageAsset } from '../ui/Stage'
import { SceneVideo } from '../ui/Video'
import styles from './Finale.module.css'

function Others({ others }: { others: ReturnType<typeof podium>['others'] }) {
  return <ol>
    {others.map(({ item, place }) => <li key={item.actor.id}><b>{place}위&nbsp; {item.actor.name}</b><span>{item.total}점</span></li>)}
  </ol>
}

function JointWinners({ winners, others, next }: ReturnType<typeof podium> & { next: () => void }) {
  return (
    <>
      <ul className={styles.joint} style={{ '--winners': winners.length } as CSSProperties}>
        {winners.map(({ actor, best }) => (
          <li key={actor.id}>
            <div><SceneVideo label={`${actor.name}의 우승 영상`} scene={best} play /></div>
            <strong data-length={actor.name.length <= 5 ? 'short' : actor.name.length <= 9 ? 'medium' : 'long'}>{actor.name}</strong>
          </li>
        ))}
      </ul>
      <section className={styles.jointStandings}>
        <h2>공동 1위 <strong>{winners[0].total}점</strong></h2>
        <Others others={others} />
        <Button data-sound="none" onClick={next}>최고의 연기 보기</Button>
      </section>
    </>
  )
}

export function Winner({ record, next }: { record: GameRecord; next: () => void }) {
  const { winners, others } = podium(record)
  const [winner] = winners
  const name = winner.actor.name
  const joint = winners.length > 1
  return (
    <Stage title={joint ? '공동 1위' : '종합 1위'} screen="winner">
      <h1 className={styles.winnerTitle}><img src={stageAsset('winner')} alt="배우가 될 상이로다!" /></h1>
      {joint ? <JointWinners winners={winners} others={others} next={next} /> : <>
        <div className={styles.winnerVideo}><SceneVideo label={`${name}의 우승 영상`} scene={winner.best} play /></div>
        <section className={styles.standings}>
          <h2>종합 1위</h2>
          <div className={styles.winnerScore}><strong style={{ '--name-size': `${nameSize(name, 266, { min: 40, max: 104 })}px` } as CSSProperties}>{name}</strong><strong>{winner.total}점</strong></div>
          <Others others={others} />
          <Button className={styles.more} data-sound="none" onClick={next}>최고의 연기 보기</Button>
        </section>
      </>}
    </Stage>
  )
}

export function Best({ record, again, share, home }: { record: GameRecord; again: () => void; share: () => void; home: () => void }) {
  const { item } = rank(record.scenes, sceneScore)[0]
  const name = record.actors.find(candidate => candidate.id === item.actorId)?.name ?? ''
  return (
    <Stage title="최고의 연기" screen="best" color={item.emotion.color}>
      <figure className={styles.bestVideo}>
        <div><SceneVideo label={`${name}의 ${item.emotion.name} 연기`} scene={item} play muted={false} mirror={false} /></div>
        <figcaption><strong>{record.line}</strong><span>다시 재생 중</span></figcaption>
      </figure>
      <section className={styles.bestInfo}>
        <h1>최고의 연기</h1>
        <strong className={styles.bestName} style={{ '--name-size': `${nameSize(name, 420, { min: 54, max: 130 })}px` } as CSSProperties}>{name}</strong>
        <strong className={styles.bestScore}>{sceneScore(item)}점</strong>
        <p>{item.round + 1}라운드 {item.emotion.name}</p>
        <div className={styles.bestActions}>
          <Button data-sound="go" onClick={again}>한 번 더 하기</Button>
          <div>
            <Button size="compact" tone="raised" onClick={share}>공유하기</Button>
            <Button size="compact" tone="raised" data-sound="back" onClick={home}>처음으로</Button>
          </div>
        </div>
      </section>
    </Stage>
  )
}
