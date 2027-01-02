import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { useLocation, useNavigate } from 'react-router'
import type { Actor } from '../game/machine'
import { distinctNames } from '../game/names'
import { preloadTransitionAssets } from '../transition/loader'
import { useScreenTransition, type TransitionHandle } from '../transition/ScreenTransition'
import { Button, Modal } from '../ui/Controls'
import { Stage, stageAsset } from '../ui/Stage'
import styles from './Home.module.css'

export const SHOW_LEADERBOARD = true

export function Home({ consent, initialActors, giveConsent, begin }: {
  consent: boolean
  initialActors?: readonly Actor[]
  giveConsent: () => void
  begin: (actors: readonly Actor[]) => void
}) {
  const faces = useRef<HTMLDivElement>(null)
  const actions = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const layer = faces.current
    const buttons = actions.current
    if (!layer || !buttons) return

    let disposed = false
    let stop: (() => void) | undefined
    void import('./homeEmotionPhysics').then(({ startHomeEmotionPhysics }) => {
      if (!disposed) stop = startHomeEmotionPhysics(layer, buttons, styles.face)
    })
    return () => {
      disposed = true
      stop?.()
    }
  }, [])

  const navigate = useNavigate()
  const { search, state } = useLocation()
  const transition = useScreenTransition()
  const modal = state?.showSetup ? (consent ? 'setup' : 'consent') : null
  const [checked, setChecked] = useState(false)
  const [count, setCount] = useState(initialActors?.length ?? 4)
  const [names, setNames] = useState(() => Array.from({ length: 4 }, (_, i) => initialActors?.[i]?.name ?? ''))
  const [starting, setStarting] = useState(false)
  const startingRef = useRef(false)
  const pendingStartRef = useRef<TransitionHandle | null>(null)
  const valid = names.slice(0, count).every(name => name.trim())
  const finalNames = distinctNames(names.slice(0, count))
  const hasDuplicateNames = finalNames.some((name, index) => names[index].trim() && name !== names[index].trim())

  useEffect(() => {
    void preloadTransitionAssets('slate').then(() => preloadTransitionAssets('curtain'))
  }, [])

  useEffect(() => {
    if (modal !== 'setup' && pendingStartRef.current) {
      pendingStartRef.current.cancel()
      pendingStartRef.current = null
      startingRef.current = false
      setStarting(false)
    }
  }, [modal])

  useEffect(() => () => {
    pendingStartRef.current?.cancel()
    pendingStartRef.current = null
    startingRef.current = false
  }, [])

  function start() {
    setChecked(false)
    navigate({ pathname: '/', search }, { state: { showSetup: true } })
  }

  function closeSetup() {
    if (startingRef.current) return
    navigate(-1)
  }

  function handleNameKey(event: KeyboardEvent<HTMLInputElement>, index: number) {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
    if (startingRef.current || event.repeat) {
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
    if (!valid || startingRef.current) return
    const actors = finalNames.map(name => ({ id: crypto.randomUUID(), name }))
    startingRef.current = true
    setStarting(true)
    let swapped = false
    const handle = transition.start('slate', {
      onSwap: () => {
        swapped = true
        pendingStartRef.current = null
        startingRef.current = false
        begin(actors)
      },
      onEnd: () => {
        if (!swapped) {
          pendingStartRef.current = null
          startingRef.current = false
          setStarting(false)
        }
      },
    })
    if (!swapped) pendingStartRef.current = handle
  }

  return (
    <Stage title={modal === 'consent' ? '이용 동의' : modal === 'setup' ? '게임 설정' : ''} screen={modal ? modal === 'consent' && checked ? 'consent-checked' : modal : 'home'}>
      <div className={styles.home}>
        <img className={styles.lights} src={stageAsset('lights')} alt="" />
        <div ref={faces} className={styles.faces} aria-hidden="true" />
        <h1 className={styles.title}><img src={stageAsset('title')} alt="누가 배우가 될 상인가" /></h1>
        <div ref={actions} className={`${styles.actions} ${!SHOW_LEADERBOARD || modal ? styles.lower : ''}`}>
          <Button size="large" data-sound="open" onClick={start}>게임 시작</Button>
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
          <input type="checkbox" data-sound="check" checked={checked} onChange={event => setChecked(event.target.checked)} />
          참가자 모두 위 내용에 동의합니다
        </label>
        <div className={styles.dialogActions}>
          <Button tone="light" data-sound="back" onClick={closeSetup}>취소</Button>
          <Button tone="violet" disabled={!checked} onClick={giveConsent}>다음</Button>
        </div>
      </Modal>
      <Modal open={modal === 'setup'} title="게임 설정" onClose={closeSetup} locked={starting}>
        <form className={styles.form} onSubmit={submit}>
          <div className={styles.count}>
            <strong>인원수</strong>
            <div>
              <Button tone="light" size="compact" aria-label="인원 줄이기" data-sound="step" data-sound-rate="0.9" disabled={count === 2} onClick={() => setCount(count - 1)}>−</Button>
              <strong aria-live="polite">{count}명</strong>
              <Button tone="light" size="compact" aria-label="인원 늘리기" data-sound="step" data-sound-rate="1.15" disabled={count === 4} onClick={() => setCount(count + 1)}>+</Button>
            </div>
          </div>
          <div className={styles.names}>
            {names.map((name, index) => (
              <label key={index} className={index < count ? undefined : styles.reserved}>
                배우 {index + 1}
                <input value={name} required disabled={index >= count} maxLength={16} autoComplete="off"
                  data-initial-focus={index === 0 ? '' : undefined}
                  enterKeyHint={index === count - 1 ? 'done' : 'next'}
                  onKeyDown={event => handleNameKey(event, index)}
                  onChange={event => {
                    const updated = event.currentTarget.value
                    setNames(previous => previous.map((value, position) => index === position ? updated : value))
                  }} />
              </label>
            ))}
          </div>
          <p className={styles.nameNote} role="status">
            <span className={hasDuplicateNames ? undefined : styles.reserved}>같은 이름에는 번호를 붙입니다.</span>
          </p>
          <div className={styles.dialogActions}>
            <Button tone="light" data-sound={starting ? 'none' : 'back'} onClick={closeSetup}>취소</Button>
            <Button tone="violet" type="submit" data-sound={starting ? 'none' : 'go'} disabled={!valid}>시작</Button>
          </div>
        </form>
      </Modal>
    </Stage>
  )
}
