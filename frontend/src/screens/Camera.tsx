import { useEffect, useState } from 'react'
import { scheduleSound } from '../audio/useAudio'
import { type BlockedDevices, deviceNames } from '../media/devices'
import { type CameraStatus, useMicrophoneLevel } from '../media/useCamera'
import { preloadTransitionAssets } from '../transition/loader'
import { createPendingTransition } from '../transition/pending'
import { useScreenTransition } from '../transition/ScreenTransition'
import { Button } from '../ui/Controls'
import { Stage, stageAsset } from '../ui/Stage'
import { CameraVideo } from '../ui/Video'
import styles from './Camera.module.css'

// Long enough to say something after the camera connects.
const silenceDelay = 5000

export function Camera({ stream, status, blockedDevices, retry, ready }: {
  stream: MediaStream | null
  status: CameraStatus
  blockedDevices: BlockedDevices
  retry: () => void
  ready: () => void
}) {
  const level = useMicrophoneLevel(stream)
  const transition = useScreenTransition()
  const blocked = status === 'blocked'
  const connected = status === 'ready'
  const [starting, setStarting] = useState(false)
  const [pending] = useState(() => createPendingTransition(setStarting))
  // One sound proves that the microphone works, so later pauses are fine.
  const [heard, setHeard] = useState(false)
  if (stream ? level > 0 && !heard : heard) setHeard(!heard)
  const [waited, setWaited] = useState(false)
  useEffect(() => {
    void preloadTransitionAssets('curtain')
  }, [])
  useEffect(() => {
    if (!connected) pending.cancel()
  }, [connected, pending])
  useEffect(() => () => {
    pending.cancel(false)
  }, [pending])
  useEffect(() => {
    if (!stream || heard) return
    const timer = window.setTimeout(() => setWaited(true), silenceDelay)
    return () => {
      clearTimeout(timer)
      setWaited(false)
    }
  }, [stream, heard])
  const names = deviceNames(blockedDevices)
  const deviceStatus = (deviceBlocked: boolean) => blocked ? deviceBlocked ? '차단됨' : '문제없음' : '확인 중'
  useEffect(() => {
    if (status === 'ready') return scheduleSound('cameraReady', 1, undefined, transition.getCameraSoundDelay())
    if (status === 'blocked') return scheduleSound('cameraBlocked', 1, undefined, transition.getCameraSoundDelay())
  }, [status, transition])

  function handleReady() {
    if (!connected) return
    pending.start(transition, 'curtain', ready)
  }

  return (
    <Stage title="카메라 및 마이크 확인" screen={blocked ? 'camera-blocked' : 'camera'}>
      <h1 className={styles.title}>{blocked ? `${names}를 켜야 시작할 수 있습니다` : '얼굴이 가운데에 들어오나요?'}</h1>
      <div className={styles.layout}>
        <div className={styles.preview}>
          {blocked ? (
            <div className={styles.blocked} role="status">
              <img src={stageAsset('camera-error')} width="200" height="200" alt="" />
              <strong>{names}가 차단되어 있습니다</strong>
              <p>주소창에서 {names} 권한을 허용하고 장치 연결을 확인해 주세요.</p>
            </div>
          ) : <CameraVideo stream={stream} />}
        </div>
        <aside className={styles.devices}>
          <div><h2>카메라</h2><p role="status">{connected ? '연결됨' : deviceStatus(blockedDevices.camera)}</p></div>
          <div>
            <h2>마이크</h2>
            <p>{connected ? level > 0 ? '소리가 잘 들립니다' : waited ? <>소리가 들리지 않습니다.<br />한마디 해 보세요.</> : '연결됨' : deviceStatus(blockedDevices.microphone)}</p>
            <div className={styles.meter} role="meter" aria-label="소리 크기" aria-valuemin={0} aria-valuemax={12} aria-valuenow={level}>
              {Array.from({ length: 12 }, (_, index) => <i key={index} data-lit={index < level} />)}
            </div>
          </div>
          <p className={styles.instructions}>{blocked ? '허용한 뒤에 다시 확인해 주세요.' : <>이 화면에 보이는 만큼만 녹화합니다.<br />한 명씩 이 자리에서 연기합니다.</>}</p>
          {blocked ? <Button tone="violet" onClick={retry}>다시 확인</Button> : <Button tone="violet" data-sound={starting ? 'none' : 'go'} disabled={!connected} onClick={handleReady}>준비 완료</Button>}
        </aside>
      </div>
    </Stage>
  )
}
