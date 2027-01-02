import { useState } from 'react'
import { emotionIcon } from '../game/emotions'
import type { GameRecord } from '../game/machine'
import { actorResults, scoreLabel, unscored, type ActorResult } from '../game/results'
import { Button } from '../ui/Controls'
import { Stage } from '../ui/Stage'
import { SceneVideo } from '../ui/Video'
import styles from './Results.module.css'

export function ActorCard({ result, place, playable = false }: { result: ActorResult; place?: number; playable?: boolean }) {
  const [active, setActive] = useState<number | null>(null)
  return (
    <article className={styles.card}>
      <header>
        <div className={styles.actor}>
          <div className={styles.avatar}><SceneVideo label={`${result.actor.name}의 대표 장면`} scene={result.best} /></div>
          <h2>{result.actor.name}</h2>
        </div>
        <div className={styles.total}>
          <span>{place ? `종합 ${place}위` : '종합 점수'}</span>
          <strong>{result.total}점</strong>
        </div>
      </header>
      <div className={styles.scenes}>
        {result.scenes.map(scene => (
          <div key={scene.round} className={styles.scene}>
            <div className={styles.clip}>
              {playable && scene.video && active !== scene.round ? (
                <button className={styles.clipButton} type="button" onClick={() => setActive(scene.round)} aria-label={`${result.actor.name} ${scene.emotion.name} 영상 재생`}>
                  <SceneVideo label={`${result.actor.name}의 ${scene.emotion.name} 연기`} scene={scene} />
                  <span aria-hidden="true">▶</span>
                </button>
              ) : <SceneVideo label={`${result.actor.name}의 ${scene.emotion.name} 연기`} scene={scene} play={active === scene.round} controls={active === scene.round} muted={active !== scene.round} />}
            </div>
            <div className={styles.feedback}>
              <div>
                <img src={emotionIcon(scene.emotion)} width="32" height="32" alt="" />
                <h3>{scene.emotion.name}</h3>
                <strong data-failed={scene.rating?.failed}>{scoreLabel(scene)}</strong>
              </div>
              <p>{scene.rating?.comment}</p>
            </div>
          </div>
        ))}
      </div>
    </article>
  )
}

export function Results({ record, next, save, retry }: {
  record: GameRecord
  next: () => void
  save: 'pending' | 'saved' | 'failed'
  retry: () => void
}) {
  const missing = unscored(record.scenes).length
  const notice = save === 'failed'
    ? missing ? `장면 ${missing}개를 채점하지 못했습니다. 다시 시도하면 점수와 기록이 저장됩니다.` : '게임 기록을 저장하지 못했습니다. 영상과 점수는 이 화면에 남아 있습니다.'
    : save === 'pending' && missing ? `장면 ${missing}개를 다시 채점하고 있습니다.` : ''
  return (
    <Stage title="배우별 연기 결과" screen="results">
      <div className={styles.scroll} role="region" aria-label="배우별 점수와 한줄평" tabIndex={0}>
        <h1>배우별 연기 결과</h1>
        <div className={styles.saveNotice} role="status">
          {notice && <p>{notice}</p>}
          {save === 'failed' && <Button size="compact" onClick={retry}>다시 시도</Button>}
        </div>
        {actorResults(record).map(result => <ActorCard key={result.actor.id} result={result} />)}
        <footer><Button data-sound="none" onClick={next}>종합 1위 보기</Button></footer>
      </div>
    </Stage>
  )
}
