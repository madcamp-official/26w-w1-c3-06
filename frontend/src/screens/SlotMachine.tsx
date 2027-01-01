import type { CSSProperties } from 'react'
import { lines, type Draw } from '../game/draw'
import { emotionIcon, emotions, type Emotion } from '../game/emotions'
import { dialogueSize, type LeverPosition } from './slotMachineState'
import styles from './SlotMachine.module.css'

const asset = (name: string) => `/design/slot/${name}.svg`

const reelCells = 11

function Cell({ emotion, named }: { emotion?: Emotion; named?: boolean }) {
  return (
    <div className={styles.cell}>
      {emotion ? <img src={emotionIcon(emotion)} alt="" /> : <span className={styles.unknown}>?</span>}
      {named && emotion && <strong data-long={emotion.name.length > 5}>{emotion.name}</strong>}
    </div>
  )
}

function Reel({ index, draw, spinning }: { index: number; draw: Draw | null; spinning: boolean }) {
  const result = draw?.emotions[index]
  const next = draw?.emotions[(index + 1) % 4]
  const passing = spinning ? emotions.slice(index * reelCells, (index + 1) * reelCells - 1) : []
  return (
    <div className={styles.reel} style={{ '--reel': index, '--cells': passing.length + 1 } as CSSProperties}>
      <div className={spinning ? styles.blur : undefined}>
        <div className={spinning ? styles.strip : undefined}>
          {(spinning || !result) && <Cell />}
          {passing.map(emotion => <Cell key={emotion.id} emotion={emotion} />)}
          {result && <Cell emotion={result} named />}
          {next && <Cell emotion={next} />}
        </div>
      </div>
    </div>
  )
}

export function SlotMachine({ draw, spinning, seconds, lever, connected, pull }: {
  draw: Draw | null
  spinning: boolean
  /** Remaining preparation time, once the draw is settled. */
  seconds: number | null
  lever: LeverPosition
  connected: boolean
  pull: () => void
}) {
  const waiting = !draw
  const size = draw ? { '--dialogue': dialogueSize(draw.line) } as CSSProperties : undefined
  return (
    <div className={styles.frame}>
      <svg className={styles.filter} aria-hidden="true"><filter id="reel-blur" x="0" width="1"><feGaussianBlur stdDeviation="0 5" /></filter></svg>
      <div className={styles.machine}>
        {waiting && connected && <img className={styles.glow} src={asset('lever-glow')} alt="" />}
        <img className={styles.layer} src={asset('machine')} alt="" />
        <div className={styles.dialogue} style={size} aria-hidden={waiting || spinning}>
          {spinning && draw ? (
            <div className={styles.blur}>
              <div className={styles.lineStrip} style={{ '--cells': 8 } as CSSProperties}>
                <div className={styles.unknown}>?</div>
                {lines.filter(line => line !== draw.line && line.length < 14).slice(0, 7).map(line => <div key={line}>{line}</div>)}
                <div>{draw.line}</div>
              </div>
            </div>
          ) : <p className={draw ? undefined : styles.unknown}>{draw?.line ?? '?'}</p>}
        </div>
        <div className={styles.reels} aria-hidden={waiting || spinning}>
          {[0, 1, 2, 3].map(index => <Reel key={index} index={index} draw={draw} spinning={spinning} />)}
        </div>
        <img className={styles.layer} src={asset('glass')} alt="" />
        <p className={styles.panel}>
          {seconds !== null ? <><b>{seconds}</b>준비하세요!</>
            : spinning && lever !== 'pull' ? '두구두구두구…'
            : connected ? '레버를 눌러 주세요' : '카메라를 연결하고 있어요'}
        </p>
        <img className={`${styles.lever} ${styles[lever]}`} src={asset(`lever-${lever}`)} alt="" />
        {waiting && connected && <img className={styles.arrow} src={asset('press-arrow')} alt="" />}
        {waiting && <button type="button" className={styles.handle} aria-label="레버를 눌러 대사와 감정 뽑기" disabled={!connected} onClick={pull} />}
      </div>
    </div>
  )
}
