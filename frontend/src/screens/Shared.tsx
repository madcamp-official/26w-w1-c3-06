import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router'
import type { GameRecord } from '../game/machine'
import { standings } from '../game/results'
import type { ShareService } from '../services/share'
import { photoFilename, savePhoto } from '../share/photoFile'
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
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    if (!photo) return
    const next = URL.createObjectURL(photo)
    setUrl(next)
    return () => URL.revokeObjectURL(next)
  }, [photo])
  if (!photo || !url) return <Stage title="공유 사진" screen="shared-empty"><Notice loading={photo !== null} /></Stage>
  const name = '누가 배우가 될 상인가'
  const files = [new File([photo], photoFilename(name, photo), { type: photo.type })]
  const canShare = navigator.canShare?.({ files }) ?? false
  return (
    <Stage title="공유 사진" screen="shared-photo">
      <div className={styles.received}>
        <img src={url} alt="공유 사진" />
        {canShare && <Button onClick={() => { void navigator.share({ files }).catch(() => undefined) }}>공유하기</Button>}
        <Button tone={canShare ? 'raised' : 'white'} onClick={() => savePhoto(url, name, photo)}>사진 저장</Button>
      </div>
    </Stage>
  )
}
