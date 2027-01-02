import type { CSSProperties } from 'react'
import type { GameRecord } from '../game/machine'
import { rank, sceneScore, standings } from '../game/results'
import { Button } from '../ui/Controls'
import { Stage, stageAsset } from '../ui/Stage'
import { SceneVideo } from '../ui/Video'
import styles from './Finale.module.css'

export function Winner({ record, next }: { record: GameRecord; next: () => void }) {
  const [winner, ...others] = standings(record)
  const name = winner.item.actor.name
  return (
    <Stage title="종합 1위" screen="winner">
      <h1 className={styles.winnerTitle}><img src={stageAsset('winner')} alt="배우가 될 상이로다!" /></h1>
      <div className={styles.winnerVideo}><SceneVideo label={`${name}의 우승 영상`} scene={winner.item.best} play /></div>
      <section className={styles.standings}>
        <h2>종합 1위</h2>
        <div className={styles.winnerScore}><strong style={{ '--name-size': name.length <= 3 ? '104px' : name.length <= 6 ? '72px' : '40px' } as CSSProperties}>{name}</strong><strong>{winner.item.total}점</strong></div>
        <ol>
          {others.map(({ item, place }) => <li key={item.actor.id}><b>{place}위&nbsp; {item.actor.name}</b><span>{item.total}점</span></li>)}
        </ol>
        <Button className={styles.more} data-sound="none" onClick={next}>최고의 연기 보기</Button>
      </section>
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
        <strong className={styles.bestName} style={{ '--name-size': name.length <= 3 ? '130px' : name.length <= 6 ? '96px' : '54px' } as CSSProperties}>{name}</strong>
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
