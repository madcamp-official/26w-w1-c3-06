import { useEffect, useState } from 'react'
import type { GameRecord } from '../game/machine'
import { actorResults } from '../game/results'
import { animatedPhoto } from './animatedPhoto'
import { stillPhoto } from './photo'

// Photos of the current game only, so that going back does not draw them again.
let cache: { version: string; photos: Map<string | null, Promise<Blob>>; gifs: Map<string | null, Blob> } | undefined

export interface SharePhoto {
  /** Available for saving or uploading once the GIF or JPEG fallback is ready. */
  blob: Blob | null
  url: string | null
  failed: boolean
}

const pending: SharePhoto = { blob: null, url: null, failed: false }

/** Pass an actor ID for a personal photo, or null for the winner. */
export function usePhoto(record: GameRecord, actorId: string | null, animate = false): SharePhoto {
  // A late score changes the photos of the same game.
  const version = JSON.stringify([record.id, ...record.scenes.map(scene => scene.rating?.score)])
  const key = JSON.stringify([version, actorId, animate])
  const [photo, setPhoto] = useState<SharePhoto & { key: string }>()
  useEffect(() => {
    if (cache?.version !== version) cache = { version, photos: new Map(), gifs: new Map() }
    const { photos, gifs } = cache
    const controller = new AbortController()
    const { signal } = controller
    let url: string | undefined
    let visible: Blob | undefined

    function show(blob: Blob, ready: boolean) {
      if (signal.aborted) return
      if (visible !== blob) {
        if (url) URL.revokeObjectURL(url)
        visible = blob
        url = URL.createObjectURL(blob)
      }
      setPhoto({ key, blob: ready ? blob : null, url: url ?? null, failed: false })
    }

    async function makePhoto() {
      const finished = animate ? gifs.get(actorId) : undefined
      if (finished) return show(finished, true)

      const actor = actorId === null ? undefined : actorResults(record).find(result => result.actor.id === actorId)
      let still = photos.get(actorId)
      if (!still) {
        still = stillPhoto(record, actor)
        photos.set(actorId, still)
        still.catch(() => photos.delete(actorId))
      }
      const jpeg = await still
      if (signal.aborted) return
      show(jpeg, !animate)
      if (!animate) return

      const gif = await animatedPhoto(record, actor, signal).catch(() => null)
      if (signal.aborted) return
      if (gif) gifs.set(actorId, gif)
      show(gif ?? jpeg, true)
    }

    void makePhoto().catch(() => {
      if (!signal.aborted) setPhoto({ ...pending, key, failed: true })
    })
    return () => {
      controller.abort()
      if (url) URL.revokeObjectURL(url)
    }
  }, [actorId, animate, key, record, version])
  return photo?.key === key ? photo : pending
}
