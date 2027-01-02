import { useEffect } from 'react'
import { scheduleSound } from '../audio/useAudio'
import { type CameraStatus, useMicrophoneLevel } from '../media/useCamera'
import { useSlateTransition } from '../transition/SlateTransition'
import { Button } from '../ui/Controls'
import { Stage, stageAsset } from '../ui/Stage'
import { CameraVideo } from '../ui/Video'
import styles from './Camera.module.css'

export function Camera({ stream, status, retry, ready }: {
  stream: MediaStream | null
  status: CameraStatus
  retry: () => void
  ready: () => void
}) {
  const level = useMicrophoneLevel(stream)
  const transition = useSlateTransition()
  const blocked = status === 'blocked'
  const connected = status === 'ready'
  useEffect(() => {
    if (status === 'ready') return scheduleSound('cameraReady', 1, undefined, transition.getCameraSoundDelay())
    if (status === 'blocked') return scheduleSound('cameraBlocked', 1, undefined, transition.getCameraSoundDelay())
  }, [status, transition])
  return (
    <Stage title="카메라 및 마이크 확인" screen={blocked ? 'camera-blocked' : 'camera'}>
      <h1 className={styles.title}>{blocked ? '카메라를 켜야 시작할 수 있습니다' : '모두 화면에 들어오나요?'}</h1>
      <div className={styles.layout}>
        <div className={styles.preview}>
          {blocked ? (
            <div className={styles.blocked} role="status">
              <img src={stageAsset('camera-error')} width="200" height="200" alt="" />
              <strong>카메라가 차단되어 있습니다</strong>
              <p>주소창의 카메라 권한과 장치 연결을 확인해 주세요.</p>
            </div>
          ) : <CameraVideo stream={stream} />}
        </div>
        <aside className={styles.devices}>
          <div><h2>카메라</h2><p role="status">{connected ? '연결됨' : blocked ? '차단됨' : '확인 중'}</p></div>
          <div>
            <h2>마이크</h2>
            <p>{connected ? level > 0 ? '소리가 잘 들립니다' : '연결됨' : '확인 전'}</p>
            <div className={styles.meter} role="meter" aria-label="소리 크기" aria-valuemin={0} aria-valuemax={12} aria-valuenow={level}>
              {Array.from({ length: 12 }, (_, index) => <i key={index} data-lit={index < level} />)}
            </div>
          </div>
          <p className={styles.instructions}>{blocked ? '허용한 뒤에 다시 확인해 주세요.' : <>게임이 끝날 때까지 이 자리에서<br />번갈아 연기합니다.</>}</p>
          {blocked ? <Button tone="violet" onClick={retry}>다시 확인</Button> : <Button tone="violet" data-sound="go" disabled={!connected} onClick={ready}>준비 완료</Button>}
        </aside>
      </div>
    </Stage>
  )
}
