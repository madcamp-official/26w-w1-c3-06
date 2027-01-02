import type { CSSProperties } from 'react'
import { emotionIcon, type Emotion } from '../game/emotions'
import { currentActor, orderForRound, roundScenes, type Actor, type Game } from '../game/machine'
import { rank, sceneScore, scoreLabel } from '../game/results'
import { type BlockedDevices, deviceNames } from '../media/devices'
import type { CameraStatus } from '../media/useCamera'
import { Button } from '../ui/Controls'
import { nameSize } from '../ui/nameSize'
import { NumberArt, Stage, stageInk } from '../ui/Stage'
import { CameraVideo, SceneVideo } from '../ui/Video'
import styles from './Round.module.css'

function Order({ actors, turn, phase }: {
  actors: readonly Actor[]
  turn: number
  phase: 'intro' | 'record' | 'next' | 'retake'
}) {
  return (
    <ol className={`${styles.order} ${phase === 'intro' ? styles.horizontal : ''}`}>
      {actors.map((actor, index) => (
        <li key={actor.id} data-current={phase === 'intro' || index === turn} data-done={phase !== 'intro' && index < turn} aria-current={index === turn ? 'step' : undefined}>
          <strong>{actor.name}</strong>
          <span>{phase === 'intro' ? `${index + 1}번째` : index < turn ? '완료' : index === turn ? phase === 'record' ? '연기 중' : phase === 'retake' ? '다시' : '준비' : phase !== 'retake' && index === turn + 1 ? '다음' : `${index + 1}번째`}</span>
        </li>
      ))}
    </ol>
  )
}

function RoundHeader({ line, emotions, round }: { line: string; emotions: readonly Emotion[]; round: number }) {
  // The desktop slot fits one large line or two smaller lines of Korean text.
  const lineSize = line.length <= 8 ? 52 : line.length <= 10 ? 42 : line.length <= 20 ? 33 : 29
  return (
    <header className={styles.header}>
      <div className={styles.dialogueSlot}>
        <h1 style={{ '--line-size': `${lineSize}px` } as CSSProperties}>{line}</h1>
      </div>
      <ol aria-label="감정 진행">
        {emotions.map((emotion, index) => (
          <li key={emotion.id} data-done={index < round} aria-current={index === round ? 'step' : undefined} style={index === round
            ? { background: emotion.color, color: stageInk(emotion.color) }
            : undefined}>
            <img src={emotionIcon(emotion)} alt="" />
            <span>{emotion.name}</span>
            {index < round && <b className={styles.done} aria-label="완료">✓</b>}
          </li>
        ))}
      </ol>
    </header>
  )
}

export function RoundScreen({ game, stream, status, blockedDevices, seconds, remaining, reconnect, retake, skip }: {
  game: Game
  stream: MediaStream | null
  status: CameraStatus
  blockedDevices: BlockedDevices
  seconds: number
  remaining: number
  reconnect: () => void
  /** Films the current take again. */
  retake: () => void
  /** Goes on with zero points for the current take. */
  skip: () => void
}) {
  const { draw, phase, round, turn, actors } = game
  if (!draw) return null
  const emotion = draw.emotions[round]
  const actor = currentActor(game)
  const order = orderForRound(actors, round)
  const header = <RoundHeader line={draw.line} emotions={draw.emotions} round={round} />
  if (phase.kind === 'intro') {
    const emotionFontSize = emotion.name.length <= 5 ? 150 : emotion.name.length <= 9 ? 92 : 74
    return (
      <Stage title={`${round + 1}라운드 안내`} color={emotion.color} screen={`round-intro-${round + 1}`}>
        <p className={styles.roundLabel}>{round + 1}라운드</p>
        <h1 className={styles.emotionName} style={{ '--emotion-font': `${emotionFontSize}px` } as CSSProperties}>{emotion.name}</h1>
        <p className={styles.introLine}>{draw.line}</p>
        <img className={styles.bigEmotion} src={emotionIcon(emotion)} alt="" />
        <p className={styles.first}>{round > 0 ? '이번에는 ' : ''}{actor.name}부터 시작합니다</p>
        <Order actors={order} turn={0} phase="intro" />
      </Stage>
    )
  }
  if (phase.kind === 'retake') {
    const connected = status === 'ready'
    return (
      <Stage title="다시 찍기" screen="retake">
        {header}
        <div className={styles.take}>
          <div className={`${styles.camera} ${styles.nextCamera}`}>
            <CameraVideo stream={stream} />
            <div className={`${styles.nextActor} ${styles.retake}`}>
              <p>녹화하지 못했습니다</p><strong>{actor.name}</strong>
              <span>{connected ? '같은 감정으로 다시 찍어 주세요' : status === 'loading' ? '카메라를 연결하고 있습니다' : `${deviceNames(blockedDevices)} 연결을 확인해 주세요`}</span>
              <Button tone="violet" data-sound={connected ? 'none' : undefined} disabled={status === 'loading'} onClick={connected ? retake : reconnect}>{connected ? '다시 찍기' : `${deviceNames(blockedDevices)} 다시 연결`}</Button>
              <Button size="compact" data-sound="none" onClick={skip}>0점으로 넘어가기</Button>
            </div>
          </div>
        </div>
        <Order actors={order} turn={turn} phase="retake" />
      </Stage>
    )
  }
  if (phase.kind === 'record' || phase.kind === 'next') {
    const recording = phase.kind === 'record'
    return (
      <Stage title={`${round + 1}라운드 연기`} recording={recording} screen={recording ? `record-${round + 1}` : 'next-actor'}>
        {header}
        <div className={`${styles.take} ${recording ? styles.filming : ''}`}>
          <div className={`${styles.camera} ${!recording ? styles.nextCamera : ''}`}>
            <CameraVideo stream={stream} />
            {recording ? (
              <><div className={styles.rec}><i />녹화 중</div><strong className={styles.nameTag}>{actor.name}</strong></>
            ) : (
              <div className={styles.nextActor}>
                <p>{turn === 0 ? '첫 번째 배우' : '다음 배우'}</p><strong style={{ '--name-size': `${nameSize(actor.name, 390, { min: 72, max: 150 })}px` } as CSSProperties}>{actor.name}</strong><span>카메라 앞에 서 주세요</span>
              </div>
            )}
          </div>
          {phase.kind === 'record' && <div className={styles.progress} aria-hidden="true">
            <i style={{ width: `${remaining / phase.length * 100}%` }} />
          </div>}
        </div>
        <Order actors={order} turn={turn} phase={phase.kind} />
        <div className={styles.clock}><NumberArt value={seconds} recording={recording} /><p>{recording ? '초 남았습니다' : '초 뒤에 녹화합니다'}</p></div>
      </Stage>
    )
  }

  const scenes = roundScenes(game)
  const reviewing = phase.kind === 'review'
  const ranks = reviewing ? rank(scenes, sceneScore) : []
  return (
    <Stage title={`${round + 1}라운드 ${reviewing ? '결과' : '채점 중'}`} screen={reviewing ? 'review' : 'scoring'}>
      {header}
      {reviewing ? (
        <div className={styles.reviewTitle}>
          <h2>{round + 1}라운드 결과</h2>
          <p>{seconds}초 뒤에 {round === 3 ? '배우별 결과를 공개합니다' : '다음 라운드를 시작합니다'}</p>
        </div>
      ) : <h2 className={styles.scoringTitle}>마지막 연기를 채점하고 있습니다</h2>}
      <div className={`${styles.reviews} ${reviewing ? '' : styles.scoring}`} data-actors={actors.length} style={{ '--actors': actors.length } as CSSProperties}>
        {actors.map((player) => {
          const scene = scenes.find(candidate => candidate.actorId === player.id)
          const place = ranks.find(entry => entry.item === scene)?.place
          const light = reviewing ? place === 1 && !scene?.rating?.failed : !scene?.rating
          return (
            <article key={player.id} className={styles.reviewCard} data-light={light}
              style={place ? { '--place': place } as CSSProperties : undefined}>
              <div className={styles.reviewVideo}><SceneVideo label={`${player.name}의 ${emotion.name} 연기`} scene={scene} play={reviewing} /></div>
              <div className={styles.reviewMeta}>
                <strong>{player.name}</strong>
                <span>{reviewing ? scene?.rating?.failed ? '' : `${place}위` : scene?.rating ? '완료' : '채점 중'}</span>
              </div>
              {reviewing && <p className={styles.score} data-failed={scene?.rating?.failed}>{scene ? scoreLabel(scene) : '0점'}</p>}
            </article>
          )
        })}
      </div>
    </Stage>
  )
}
