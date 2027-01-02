import { useEffect, useState } from 'react'
import type { GameRecord } from '../game/machine'
import { actorResults } from '../game/results'
import { animatedPhoto } from './animatedPhoto'
import { stillPhoto } from './photo'

// Photos of the current game only, so that going back does not draw them again.
let cache: {
  version: string
  photos: Map<string | null, Promise<Blob>>
  gifs: Map<string | null, Blob>
  videos: Map<string | null, Blob>
} | undefined

export interface SharePhoto {
  /** Available for saving or uploading once the GIF or JPEG fallback is ready. */
  blob: Blob | null
  url: string | null
  failed: boolean
  video: Blob | null
  makingVideo: boolean
}

const pending: SharePhoto = { blob: null, url: null, failed: false, video: null, makingVideo: false }

/** Pass an actor ID for a personal photo, or null for the winner. */
export function usePhoto(record: GameRecord, actorId: string | null, animate = false): SharePhoto {
  // A late score changes the photos of the same game.
  const version = JSON.stringify([record.id, ...record.scenes.map(scene => scene.rating?.score)])
  const key = JSON.stringify([version, actorId, animate])
  const [photo, setPhoto] = useState<SharePhoto & { key: string }>()
  useEffect(() => {
    if (cache?.version !== version) cache = { version, photos: new Map(), gifs: new Map(), videos: new Map() }
    const { photos, gifs, videos } = cache
    const controller = new AbortController()
    const { signal } = controller
    let url: string | undefined
    let visible: Blob | undefined

    function show(blob: Blob, ready: boolean, video: Blob | null = null, makingVideo = false) {
      if (signal.aborted) return
      if (visible !== blob) {
        if (url) URL.revokeObjectURL(url)
        visible = blob
        url = URL.createObjectURL(blob)
      }
      setPhoto({ key, blob: ready ? blob : null, url: url ?? null, failed: false, video, makingVideo })
    }

    async function makePhoto() {
      const actor = actorId === null ? undefined : actorResults(record).find(result => result.actor.id === actorId)
      const finished = animate ? gifs.get(actorId) : undefined
      if (finished) return finish(finished)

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
      await finish(gif ?? jpeg)

      async function finish(blob: Blob) {
        const cachedVideo = videos.get(actorId)
        show(blob, true, cachedVideo)
        if (cachedVideo || !globalThis.VideoEncoder || !globalThis.VideoFrame) return
        try {
          const { canMakeStoryVideo, makeStoryVideo } = await import('./storyVideo')
          if (signal.aborted || !await canMakeStoryVideo() || signal.aborted) return
          show(blob, true, null, true)
          const video = await makeStoryVideo(record, actor, signal)
          if (signal.aborted) return
          if (video) videos.set(actorId, video)
          show(blob, true, video)
        } catch {
          show(blob, true)
        }
      }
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
