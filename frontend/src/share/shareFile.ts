const extensions: Record<string, string> = { 'image/gif': 'gif', 'image/jpeg': 'jpg', 'video/mp4': 'mp4' }

export function shareFilename(name: string, mime: string) {
  const extension = extensions[mime] ?? 'jpg'
  return name.replace(/[\\/:*?"<>|]/g, '_') + '.' + extension
}

export function saveShareFile(url: string, name: string, mime: string) {
  const link = document.createElement('a')
  link.href = url
  link.download = shareFilename(name, mime)
  link.click()
}

export function saveShareBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  saveShareFile(url, name, blob.type)
  setTimeout(() => URL.revokeObjectURL(url), 30_000)
}
