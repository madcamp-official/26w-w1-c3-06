/** A recording that stays on the server and needs a short-lived address to play. */
export interface RemoteVideo {
  url(): Promise<string>
}

export type VideoSource = Blob | RemoteVideo

export async function openVideo(source: VideoSource): Promise<{ url: string; release(): void }> {
  if (source instanceof Blob) {
    const url = URL.createObjectURL(source)
    return { url, release: () => URL.revokeObjectURL(url) }
  }
  return { url: await source.url(), release: () => undefined }
}
