import { useState, type CSSProperties, type FormEvent, type KeyboardEvent } from 'react'
import { useLocation, useNavigate } from 'react-router'
import type { Actor } from '../game/machine'
import { Button, Modal } from '../ui/Controls'
import { Stage, stageAsset } from '../ui/Stage'
import styles from './Home.module.css'

export const SHOW_LEADERBOARD = true

// x, y, box size, image size, tilt (degrees), release delay (ms)
const faces = [
  [-65.49, 619.51, 250.987, 222.222, -8, 0],
  [133.58, 643.58, 236.84, 204.444, 10, 110],
  [325.92, 717.92, 144.163, 124.444, -10, 185],
  [438.15, 702.15, 175.691, 155.556, 8, 85],
  [586.05, 745.05, 109.905, 100, -6, 240],
  [668.01, 701.01, 177.975, 155.556, -9, 155],
  [811.92, 717.92, 144.163, 124.444, 10, 65],
  [916.56, 648.56, 222.883, 200, -7, 145],
  [1091.42, 623.42, 249.165, 217.778, 9, 30],
  [86.29, 543.29, 163.413, 137.778, 12, 405],
  [-51.59, 483.41, 183.18, 151.111, -14, 350],
  [44.53, 417.53, 120.941, 97.778, 16, 645],
  [319.21, 660.21, 91.59, 75.556, 14, 520],
  [1027.47, 529.47, 175.056, 151.111, -10, 455],
  [1159.29, 503.29, 163.413, 137.778, 12, 380],
  [1121.43, 443.43, 113.14, 93.333, -14, 670],
  [870.56, 652.56, 94.885, 80, 12, 485],
  [277.2, 515.2, 89.605, 71.111, -18, 760],
  [920.4, 508.4, 95.206, 75.556, 18, 710],
] as const

function faceStyle([x, y, box, , angle, delay]: typeof faces[number]): CSSProperties {
  const top = y / 832
  return {
    left: `${x / 1280 * 100}%`,
    top: `${top * 100}%`,
    width: `${box / 1280 * 100}%`,
    '--delay': `${delay}ms`,
    '--duration': `${Math.round(1200 * Math.sqrt((y + box) / 832))}ms`,
    '--top': top,
    '--drift': `${-angle * 1.6}%`,
    '--spin': `${angle * 3}deg`,
  } as CSSProperties
}

export function Home({ consent, initialActors, giveConsent, begin }: {
  consent: boolean
  initialActors?: readonly Actor[]
  giveConsent: () => void
  begin: (actors: readonly Actor[]) => void
}) {
  const navigate = useNavigate()
  const { search, state } = useLocation()
  const modal = state?.showSetup ? (consent ? 'setup' : 'consent') : null
  const [checked, setChecked] = useState(false)
  const [count, setCount] = useState(initialActors?.length ?? 4)
  const [names, setNames] = useState(() => Array.from({ length: 4 }, (_, i) => initialActors?.[i]?.name ?? ''))
  const valid = names.slice(0, count).every(name => name.trim())

  function start() {
    setChecked(false)
    navigate({ pathname: '/', search }, { state: { showSetup: true } })
  }

  function closeSetup() {
    navigate(-1)
  }

  function handleNameKey(event: KeyboardEvent<HTMLInputElement>, index: number) {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
    if (event.repeat) {
      event.preventDefault()
      return
    }
    if (index === count - 1 && valid) return

    event.preventDefault()
    const inputs = event.currentTarget.form?.querySelectorAll('input')
    const next = index + 1 < count ? index + 1 : names.findIndex(name => !name.trim())
    inputs?.[next]?.focus()
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!valid) return
    begin(names.slice(0, count).map(name => ({ id: crypto.randomUUID(), name: name.trim() })))
  }

  return (
    <Stage title={modal === 'consent' ? '이용 동의' : modal === 'setup' ? '게임 설정' : ''} screen={modal ? modal === 'consent' && checked ? 'consent-checked' : modal : 'home'}>
      <div className={styles.home}>
        <img className={styles.lights} src={stageAsset('lights')} alt="" />
        <div className={styles.faces} aria-hidden="true">
          {faces.map((face, index) => {
            const [, , box, size, angle] = face
            return (
              <span key={index} className={styles.face} style={faceStyle(face)}>
                <img src={stageAsset(`face-${index + 1}`)} style={{ width: `${size / box * 100}%`, transform: `rotate(${angle}deg)` }} alt="" />
              </span>
            )
          })}
        </div>
        <h1 className={styles.title}><img src={stageAsset('title')} alt="누가 배우가 될 상인가" /></h1>
        <div className={`${styles.actions} ${!SHOW_LEADERBOARD || modal ? styles.lower : ''}`}>
          <Button size="large" onClick={start}>게임 시작</Button>
          {SHOW_LEADERBOARD && !modal && <Button tone="raised" size="compact" onClick={() => navigate({ pathname: '/leaderboard', search })}>리더보드</Button>}
        </div>
      </div>
      <Modal open={modal === 'consent'} title="게임을 시작하기 전에 확인해 주세요" onClose={closeSetup} wide>
        <dl className={styles.terms}>
          <dt>녹화</dt><dd>카메라와 마이크로 연기 장면을 녹화합니다.</dd>
          <dt>AI 분석</dt><dd>AI가 녹화한 영상을 분석해 점수와 한줄평을 만듭니다.</dd>
          <dt>저장</dt><dd>영상과 점수를 게임 서버에 저장합니다.</dd>
          <dt>공개</dt><dd>이름과 점수는 전체 리더보드에 공개됩니다.<br />공유하지 않은 영상은 이 컴퓨터에서만 볼 수 있습니다.</dd>
          <dt>공유</dt><dd>사진이나 링크를 공유하면 받은 사람이 볼 수 있습니다.<br />게임 기록 링크에는 모든 연기 영상이 포함됩니다.</dd>
        </dl>
        <label className={styles.agreement}>
          <input type="checkbox" checked={checked} onChange={event => setChecked(event.target.checked)} />
          참가자 모두 위 내용에 동의합니다
        </label>
        <div className={styles.dialogActions}>
          <Button tone="light" onClick={closeSetup}>취소</Button>
          <Button tone="violet" disabled={!checked} onClick={giveConsent}>다음</Button>
        </div>
      </Modal>
      <Modal open={modal === 'setup'} title="게임 설정" onClose={closeSetup}>
        <form className={styles.form} onSubmit={submit}>
          <div className={styles.count}>
            <strong>인원수</strong>
            <div>
              <Button tone="light" size="compact" aria-label="인원 줄이기" disabled={count === 2} onClick={() => setCount(count - 1)}>−</Button>
              <strong aria-live="polite">{count}명</strong>
              <Button tone="light" size="compact" aria-label="인원 늘리기" disabled={count === 4} onClick={() => setCount(count + 1)}>+</Button>
            </div>
          </div>
          <div className={styles.names}>
            {names.slice(0, count).map((name, index) => (
              <label key={index}>
                배우 {index + 1}
                <input value={name} required maxLength={16} autoComplete="off"
                  data-initial-focus={index === 0 ? '' : undefined}
                  enterKeyHint={index < count - 1 ? 'next' : 'done'}
                  onKeyDown={event => handleNameKey(event, index)}
                  onChange={event => {
                    const updated = event.currentTarget.value
                    setNames(previous => previous.map((value, position) => index === position ? updated : value))
                  }} />
              </label>
            ))}
          </div>
          <div className={styles.dialogActions}>
            <Button tone="light" onClick={closeSetup}>취소</Button>
            <Button tone="violet" type="submit" disabled={!valid}>시작</Button>
          </div>
        </form>
      </Modal>
    </Stage>
  )
}
