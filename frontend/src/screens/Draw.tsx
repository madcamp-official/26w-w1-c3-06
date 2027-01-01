import { type CSSProperties } from 'react'
import { lines } from '../game/draw'
import { emotionIcon, emotions, type Emotion } from '../game/emotions'
import type { Game } from '../game/machine'
import { Button } from '../ui/Controls'
import { NumberArt, Stage, stageAsset, stageInk } from '../ui/Stage'
import styles from './Draw.module.css'

function Reel({ index, result, spinning }: { index: number; result?: Emotion; spinning: boolean }) {
  return (
    <div className={styles.reel} style={result && !spinning
      ? { background: result.color, color: stageInk(result.color) }
      : undefined}>
      {spinning && result ? (
        <div className={styles.strip} style={{ '--reel-duration': `${1250 + 165 * index}ms` } as CSSProperties}>
          {[...emotions.slice(index * 7, index * 7 + 7), result].map((emotion, position) => (
            <div key={position}><img src={emotionIcon(emotion)} alt="" /></div>
          ))}
        </div>
      ) : result ? (
        <><div className={styles.disc}><img src={emotionIcon(result)} alt="" /></div><strong>{result.name}</strong></>
      ) : <span aria-hidden="true">?</span>}
    </div>
  )
}

export function DrawScreen({ game, seconds, connected, spin }: { game: Game; seconds: number; connected: boolean; spin: () => void }) {
  const kind = game.phase.kind
  const spinning = kind === 'spin'
  const ready = kind === 'drawn'
  const started = kind === 'start'
  const draw = game.draw
  if (started && draw) {
    return (
      <Stage title="게임 시작" screen="game-start">
        <h1 className={styles.startTitle}><img src={stageAsset('start')} alt="게임 시작!" /></h1>
        <p className={styles.startLine}>{draw.line}</p>
        <div className={styles.startFaces} aria-hidden="true">
          {draw.emotions.map(emotion => <img key={emotion.id} src={emotionIcon(emotion)} alt="" />)}
        </div>
      </Stage>
    )
  }
  return (
    <Stage title="대사와 감정 뽑기" screen={ready ? 'draw-result' : spinning ? 'draw-spin' : 'draw'}>
      <h1 className={styles.title}>{ready ? '이 대사를 네 가지 감정으로 연기합니다' : spinning ? '대사와 감정을 고르고 있습니다' : '어떤 연기를 하게 될까요?'}</h1>
      <img className={`${styles.lever} ${spinning || ready ? styles.pulled : ''}`} src={stageAsset('lever')} alt="" />
      <div className={styles.machine}>
        <div className={`${styles.dialogue} ${ready ? styles.chosen : ''}`} style={ready && draw && draw.line.length > 18 ? { '--line-size': '58px' } as CSSProperties : undefined}>
          {spinning && draw ? <div className={styles.lineStrip} aria-hidden="true">
            {[...lines.slice(0, 6), draw.line].map((line, index) => <div key={index}>{line}</div>)}
          </div> : draw?.line ?? '?'}
        </div>
        <div className={styles.reels}>
          {[0, 1, 2, 3].map(index => <Reel key={index} index={index} result={draw?.emotions[index]} spinning={spinning} />)}
        </div>
      </div>
      {ready ? (
        <div className={styles.countdown}>
          <NumberArt value={seconds} />
          <div><strong>준비하세요!</strong><p>{seconds}초 뒤 바로 게임이 시작됩니다</p></div>
        </div>
      ) : <Button className={`${styles.spin} ${spinning ? styles.spinning : ''}`} disabled={spinning || !connected} onClick={spin}>{spinning ? '돌아가는 중' : '돌리기'}</Button>}
    </Stage>
  )
}
