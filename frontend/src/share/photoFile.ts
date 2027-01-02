export function photoFilename(name: string, photo: Blob) {
  const extension = photo.type === 'image/gif' ? 'gif' : 'jpg'
  return name.replace(/[\\/:*?"<>|]/g, '_') + '.' + extension
}

export function savePhoto(url: string, name: string, photo: Blob) {
  const link = document.createElement('a')
  link.href = url
  link.download = photoFilename(name, photo)
  link.click()
}
