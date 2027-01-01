import { emotionIcon } from '../game/emotions'
import type { Game } from '../game/machine'
import { Stage, stageAsset } from '../ui/Stage'
import { SlotMachine } from './SlotMachine'
import { useLever } from './slotMachineState'
import styles from './Draw.module.css'

export function DrawScreen({ game, seconds, connected, spin }: { game: Game; seconds: number; connected: boolean; spin: () => void }) {
  const kind = game.phase.kind
  const spinning = kind === 'spin'
  const ready = kind === 'drawn'
  const started = kind === 'start'
  const draw = game.draw
  const lever = useLever(spinning)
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
  const pulling = spinning && lever !== 'up'
  return (
    <Stage title="대사와 감정 뽑기" screen={ready ? 'draw-result' : spinning ? 'draw-spin' : 'draw'}>
      <img className={styles.backdrop} src="/design/slot/backdrop.svg" alt="" />
      <h1 className={styles.title}>{ready ? '이 대사를 네 가지 감정으로 연기합니다' : spinning && !pulling ? '대사와 감정을 고르고 있습니다' : '어떤 연기를 하게 될까요?'}</h1>
      <SlotMachine draw={draw} spinning={spinning} seconds={ready ? seconds : null} lever={lever} connected={connected} pull={spin} />
    </Stage>
  )
}
