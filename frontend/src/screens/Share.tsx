import { useEffect, useState, type ReactNode } from 'react'
import { audio } from '../audio/player'
import type { GameRecord } from '../game/machine'
import { actorResults, standings } from '../game/results'
import type { ShareService } from '../services/share'
import { saveShareBlob, saveShareFile } from '../share/shareFile'
import { usePhoto, type SharePhoto } from '../share/usePhoto'
import { Button } from '../ui/Controls'
import { QrCode } from '../ui/QrCode'
import { Stage } from '../ui/Stage'
import { SceneVideo } from '../ui/Video'
import { ActorCard } from './Results'
import styles from './Share.module.css'

interface ShareProps {
  record: GameRecord
  back: () => void
  share?: ShareService
}

function Header({ title, back }: { title: string; back: () => void }) {
  return <header className={styles.header}><h1>{title}</h1><Button size="compact" tone="raised" data-sound="back" onClick={back}>뒤로</Button></header>
}

function Photo({ photo, label }: { photo: SharePhoto; label: string }) {
  if (photo.url) return <img src={photo.url} alt={label} />
  return <p role="status">{photo.failed ? '사진을 만들지 못했습니다.' : '사진을 만들고 있습니다.'}</p>
}

export function ShareMenu({ record, back, actor, winner, link }: ShareProps & { actor: () => void; winner: () => void; link: () => void }) {
  const results = actorResults(record)
  const personal = usePhoto(record, record.actors[0].id)
  const first = usePhoto(record, null)
  return (
    <Stage title="공유하기" screen="share">
      <Header title="무엇을 공유할까요?" back={back} />
      <div className={styles.choices}>
        <button type="button" onClick={actor}>
          <span className={styles.preview}><Photo photo={personal} label="" /></span>
          <strong>개인 기록 사진</strong><span>배우별 연기 4개와 점수</span>
        </button>
        <button type="button" onClick={winner}>
          <span className={styles.preview}><Photo photo={first} label="" /></span>
          <strong>1등 사진</strong><span>종합 1위의 얼굴과 점수</span>
        </button>
        <button type="button" onClick={link}>
          <span className={`${styles.preview} ${styles.rows}`} aria-hidden="true">
            {results.map(result => (
              <span key={result.actor.id}>
                <i><SceneVideo label="" scene={result.best} /></i><b>{result.actor.name}</b><b>{result.total}점</b>
              </span>
            ))}
          </span>
          <strong>게임 기록 링크</strong><span>모든 연기 영상과 점수</span>
        </button>
      </div>
    </Stage>
  )
}

/** Uploads the photo as soon as it is ready and shows where a phone can pick it up. */
function PhoneCode({ record, photo, video, share }: {
  record: GameRecord; photo: Blob | null; video: Blob | null; share?: ShareService
}) {
  const [address, setAddress] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [videoFailed, setVideoFailed] = useState(false)
  const [videoAttempt, setVideoAttempt] = useState(0)
  useEffect(() => {
    setAddress(null)
    setFailed(false)
    if (!share || !photo) return
    const controller = new AbortController()
    const { signal } = controller
    share.publishPhoto(record.id, photo, undefined, signal).then(
      value => { if (!signal.aborted) setAddress(value) },
      () => { if (!signal.aborted) setFailed(true) },
    )
    return () => controller.abort()
  }, [attempt, photo, record.id, share])
  useEffect(() => {
    if (!share || !address || !photo || !video) return
    setVideoFailed(false)
    const controller = new AbortController()
    void share.publishPhoto(record.id, photo, video, controller.signal).catch(() => {
      if (!controller.signal.aborted) setVideoFailed(true)
    })
    return () => controller.abort()
  }, [address, photo, record.id, share, video, videoAttempt])
  return (
    <section className={styles.phone}>
      <div className={styles.code} role="status">
        {address ? <QrCode text={address} label="휴대폰으로 사진을 받는 QR 코드" />
          : <p>{!share ? 'QR 코드는 준비 중입니다' : failed ? 'QR 코드를 만들지 못했습니다' : 'QR 코드를 만들고 있습니다'}</p>}
      </div>
      <div>
        <h2>휴대폰으로 받기</h2>
        {share ? <p>카메라로 QR 코드를 찍으면 휴대폰에서 사진과 완성된 영상을 저장하거나 공유할 수 있습니다.</p>
          : <p>아직 휴대폰으로 보낼 수 없습니다. 이 컴퓨터에 저장해 주세요.</p>}
        {failed && <Button tone="light" size="compact" onClick={() => setAttempt(attempt + 1)}>다시 만들기</Button>}
        {videoFailed && <Button tone="light" size="compact" onClick={() => setVideoAttempt(videoAttempt + 1)}>영상 다시 보내기</Button>}
      </div>
    </section>
  )
}

function PhotoShare({ record, back, share, title, photo, file, children }: ShareProps & {
  title: string
  photo: SharePhoto
  file: string
  children?: ReactNode
}) {
  return (
    <Stage title={title} screen="share-photo">
      <div className={styles.photoLayout}>
        <div className={styles.photo}><Photo photo={photo} label={`${file} 미리보기`} /></div>
        <div className={styles.side}>
          <Header title={title} back={back} />
          {children}
          <PhoneCode key={photo.url} record={record} photo={photo.blob} video={photo.video} share={share} />
          <div className={styles.photoActions}>
            <Button data-sound="success" disabled={!photo.blob} onClick={() => {
              if (photo.url && photo.blob) saveShareFile(photo.url, file, photo.blob.type)
            }}>{photo.blob?.type === 'image/jpeg' ? '사진 저장' : 'GIF 저장'}</Button>
            {(photo.makingVideo || photo.video) && (
              <Button tone="raised" disabled={!photo.video} onClick={() => {
                if (photo.video) saveShareBlob(photo.video, file)
              }}>{photo.video ? '인스타용 영상 저장' : '인스타용 영상을 만들고 있습니다'}</Button>
            )}
          </div>
        </div>
      </div>
    </Stage>
  )
}

export function ActorShare({ record, ...props }: ShareProps) {
  const [selected, setSelected] = useState(record.actors[0].id)
  const photo = usePhoto(record, selected, true)
  const name = record.actors.find(({ id }) => id === selected)?.name ?? ''
  return (
    <PhotoShare {...props} record={record} title="개인 기록 사진" photo={photo} file={`${name} 배우`}>
      <div className={styles.actors} role="group" aria-label="배우 선택">
        {actorResults(record).map(({ actor, best }) => (
          <button key={actor.id} type="button" data-sound="tab" aria-pressed={actor.id === selected} onClick={() => setSelected(actor.id)}>
            <i aria-hidden="true"><SceneVideo label="" scene={best} /></i><span>{actor.name}</span>
          </button>
        ))}
      </div>
    </PhotoShare>
  )
}

export function WinnerShare({ record, ...props }: ShareProps) {
  const photo = usePhoto(record, null, true)
  return <PhotoShare {...props} record={record} title="1등 사진" photo={photo} file="배우가 될 상이로다" />
}

async function copy(text: string, field: HTMLInputElement | null): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    field?.select()
    return false
  }
}

export function LinkShare({ record, back, share }: ShareProps) {
  const [address, setAddress] = useState<string | null>(null)
  const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle')
  const [notice, setNotice] = useState('')
  const [field, setField] = useState<HTMLInputElement | null>(null)

  async function publish() {
    if (!share || state === 'busy') return
    setState('busy')
    try {
      setAddress(await share.publishGame(record.id))
      setState('idle')
      audio.play('success')
    } catch {
      setState('failed')
      audio.play('fail')
    }
  }

  return (
    <Stage title="게임 기록 링크" screen="share-link">
      <Header title="게임 기록 링크" back={back} />
      <div className={styles.linkLayout}>
        <div className={styles.gamePreview} inert aria-hidden="true">
          <div>
            <h2>{record.line}</h2>
            {standings(record).map(({ item, place }) => <ActorCard key={item.actor.id} result={item} place={place} playable />)}
          </div>
        </div>
        {address ? (
          <section className={styles.ready}>
            <h2 role="status">링크를 만들었습니다</h2>
            <div><QrCode text={address} label="게임 기록으로 연결되는 QR 코드" /></div>
            <input ref={setField} readOnly value={address.replace(/^https?:\/\//, '')} aria-label="링크 주소" onFocus={event => event.currentTarget.select()} />
            <Button tone="violet" data-sound="none" onClick={() => {
              void copy(address, field).then(done => {
                audio.play(done ? 'success' : 'fail')
                setNotice(done ? '링크를 복사했습니다' : '주소를 직접 복사해 주세요')
              })
            }}>링크 복사</Button>
            <p role="status">{notice}</p>
          </section>
        ) : (
          <section className={styles.explain}>
            <p>링크를 받은 사람은 배우 {record.actors.length}명의 연기 영상과 점수, 한줄평을 볼 수 있습니다.</p>
            <p>링크를 만들기 전까지는 영상이 다른 사람에게 공개되지 않습니다.</p>
            <Button disabled={!share || state === 'busy'} onClick={() => { void publish() }}>{state === 'busy' ? '만드는 중' : '링크 만들기'}</Button>
            <p role="status">{!share ? '링크 공유는 준비 중입니다.' : state === 'failed' ? '링크를 만들지 못했습니다. 다시 시도해 주세요.' : ''}</p>
          </section>
        )}
      </div>
    </Stage>
  )
}
