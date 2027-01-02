import { useEffect, useState } from 'react'
import type { GameRecord } from '../game/machine'
import { actorResults } from '../game/results'
import { actorPhoto, winnerPhoto } from './photo'

// Photos of the current game only, so that going back does not draw them again.
let cache: { version: string; photos: Map<string, Promise<Blob>> } | undefined

/** Pass an actor ID for a personal photo, or null for the winner. */
function photoOf(record: GameRecord, actorId: string | null): Promise<Blob> {
  // A late score changes the photos of the same game.
  const version = [record.id, ...record.scenes.map(scene => scene.rating?.score)].join()
  if (cache?.version !== version) cache = { version, photos: new Map() }
  const { photos } = cache
  const key = actorId ?? 'winner'
  let photo = photos.get(key)
  if (!photo) {
    const result = actorResults(record).find(({ actor }) => actor.id === actorId)
    photo = result ? actorPhoto(record, result) : winnerPhoto(record)
    photos.set(key, photo)
    photo.catch(() => photos.delete(key))
  }
  return photo
}

export interface SharePhoto {
  blob: Blob | null
  url: string | null
  failed: boolean
}

export function usePhoto(record: GameRecord, actorId: string | null): SharePhoto {
  const [photo, setPhoto] = useState<SharePhoto>({ blob: null, url: null, failed: false })
  useEffect(() => {
    let active = true
    let url: string | undefined
    setPhoto({ blob: null, url: null, failed: false })
    photoOf(record, actorId).then(blob => {
      if (!active) return
      url = URL.createObjectURL(blob)
      setPhoto({ blob, url, failed: false })
    }, () => { if (active) setPhoto({ blob: null, url: null, failed: true }) })
    return () => {
      active = false
      if (url) URL.revokeObjectURL(url)
    }
  }, [actorId, record])
  return photo
}

export function savePhoto(url: string, name: string) {
  const link = document.createElement('a')
  link.href = url
  link.download = `${name.replace(/[\\/:*?"<>|]/g, '_')}.jpg`
  link.click()
}
