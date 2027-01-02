import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router'
import type { GameRecord } from '../game/machine'
import { standings } from '../game/results'
import type { ShareService } from '../services/share'
import { saveShareFile, shareFilename } from '../share/shareFile'
import { Button } from '../ui/Controls'
import { Stage } from '../ui/Stage'
import { ActorCard } from './Results'
import detail from './RecordDetail.module.css'
import results from './Results.module.css'
import styles from './Share.module.css'

const date = new Intl.DateTimeFormat('ko-KR', { month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' })

/** undefined while loading, null when the address does not lead anywhere. */
function useShared<T>(load: ((token: string) => Promise<T | null>) | undefined): T | null | undefined {
  const { token = '' } = useParams()
  const [value, setValue] = useState<T | null>()
  useEffect(() => {
    let active = true
    const set = (next: T | null) => { if (active) setValue(next) }
    if (load) load(token).then(set, () => set(null))
    else set(null)
    return () => { active = false }
  }, [load, token])
  return value
}

function Notice({ loading }: { loading: boolean }) {
  const navigate = useNavigate()
  return (
    <div className={styles.notice}>
      <h1 role="status">{loading ? '불러오고 있습니다' : '볼 수 없는 주소입니다'}</h1>
      {!loading && <><p>지워졌거나 잘못된 주소일 수 있습니다.</p><Button data-sound="back" onClick={() => navigate('/')}>처음으로</Button></>}
    </div>
  )
}

export function SharedGame({ share }: { share?: ShareService }) {
  const navigate = useNavigate()
  const record = useShared<GameRecord>(share?.openGame)
  if (!record) return <Stage title="게임 기록" screen="shared-empty"><Notice loading={record === undefined} /></Stage>
  return (
    <Stage title={record.line} screen="detail">
      <div className={results.scroll} role="region" aria-label="게임 기록" tabIndex={0}>
        <header className={detail.header}>
          <div>
            <h1>{record.line}</h1>
            <p>{date.format(record.completedAt)} · {record.actors.map(actor => actor.name).join(', ')}</p>
          </div>
          <Button size="compact" tone="raised" onClick={() => navigate('/')}>나도 해보기</Button>
        </header>
        {standings(record).map(({ item, place }) => <ActorCard key={item.actor.id} result={item} place={place} playable />)}
      </div>
    </Stage>
  )
}

export function SharedPhoto({ share }: { share?: ShareService }) {
  const photo = useShared<Blob>(share?.openPhoto)
  const { token = '' } = useParams()
  const videoUrl = usePhotoVideo(photo ? share : undefined, token)
  const [showVideo, setShowVideo] = useState(false)
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    if (!photo) return
    const next = URL.createObjectURL(photo)
    setUrl(next)
    return () => URL.revokeObjectURL(next)
  }, [photo])
  if (!photo || !url) return <Stage title="공유 사진" screen="shared-empty"><Notice loading={photo !== null} /></Stage>
  const files = [new File([photo], shareFilename(shareName, photo.type), { type: photo.type })]
  const canShare = navigator.canShare?.({ files }) ?? false
  const photoLabel = photo.type === 'image/gif' ? 'GIF' : '사진'
  return (
    <Stage title="공유 사진" screen="shared-photo">
      <div className={styles.received}>
        {videoUrl && (
          <div className={styles.mediaChoices} role="group" aria-label="공유 파일 선택">
            <Button size="compact" tone={showVideo ? 'raised' : 'white'} aria-pressed={!showVideo} onClick={() => setShowVideo(false)}>{photoLabel}</Button>
            <Button size="compact" tone={showVideo ? 'white' : 'raised'} aria-pressed={showVideo} onClick={() => setShowVideo(true)}>인스타용 영상</Button>
          </div>
        )}
        {showVideo && videoUrl && share ? <ReceivedVideo url={videoUrl} share={share} token={token} /> : <>
          <img src={url} alt="공유 사진" />
          <div className={styles.mediaChoices}>
            <Button size="compact" tone="white" onClick={() => saveShareFile(url, shareName, photo.type)}>{photoLabel} 저장</Button>
            {canShare && <Button size="compact" tone="raised" onClick={() => { void navigator.share({ files }).catch(() => undefined) }}>{photoLabel} 공유</Button>}
          </div>
        </>}
      </div>
    </Stage>
  )
}

const shareName = '누가 배우가 될 상인가'

function usePhotoVideo(share: ShareService | undefined, token: string) {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    if (!share) return
    const controller = new AbortController()
    const { signal } = controller
    const deadline = Date.now() + 60_000
    let retry: ReturnType<typeof setTimeout> | undefined
    const find = async () => {
      const address = await share.findPhotoVideo(token, signal).catch(() => null)
      if (signal.aborted) return
      if (address) setUrl(address)
      else if (Date.now() < deadline) retry = setTimeout(() => { void find() }, 3000)
    }
    void find()
    return () => {
      controller.abort()
      clearTimeout(retry)
    }
  }, [share, token])
  return url
}

function ReceivedVideo({ url, share, token }: { url: string; share: ShareService; token: string }) {
  const [file, setFile] = useState<File | null>(null)
  useEffect(() => {
    if (!navigator.share || !navigator.canShare) return
    const controller = new AbortController()
    const { signal } = controller
    void share.loadPhotoVideo(token, signal).then(blob => {
      if (signal.aborted) return
      const video = new File([blob], shareFilename(shareName, 'video/mp4'), { type: 'video/mp4' })
      if (navigator.canShare({ files: [video] })) setFile(video)
    }).catch(() => undefined)
    return () => controller.abort()
  }, [share, token])
  return <>
    <video src={url} aria-label="인스타용 영상" controls playsInline preload="metadata" />
    <div className={styles.mediaChoices}>
      <Button size="compact" tone="white" onClick={() => saveShareFile(url, shareName, 'video/mp4')}>영상 저장</Button>
      {file && <Button size="compact" tone="raised" onClick={() => { void navigator.share({ files: [file] }).catch(() => undefined) }}>영상 공유</Button>}
    </div>
  </>
}
