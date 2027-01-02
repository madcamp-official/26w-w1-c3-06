/** How much closer the picture is than the full height of the camera. */
const zoom = 1.3
// Small enough to upload quickly, and sharp enough for a face.
const size = 480
const frameRate = 24

/** The square in the middle of the camera picture that the game shows and records. */
export function cropBox(width: number, height: number) {
  const side = Math.min(width, height) / zoom
  return { x: (width - side) / 2, y: (height - side) / 2, side }
}

/** Films only the middle of the camera, so people next to the actor stay out of the recording. */
export async function cropCamera(source: MediaStream): Promise<{ stream: MediaStream; release(): void }> {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const context = canvas.getContext('2d')
  if (!context || !canvas.captureStream) throw new Error('The camera picture cannot be cropped')

  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.srcObject = source
  await video.play()

  const draw = () => {
    const { videoWidth, videoHeight } = video
    if (!videoWidth || !videoHeight) return
    const { x, y, side } = cropBox(videoWidth, videoHeight)
    context.drawImage(video, x, y, side, side, 0, 0, size, size)
  }
  draw()
  const timer = window.setInterval(draw, 1000 / frameRate)
  const cropped = canvas.captureStream(frameRate)
  return {
    stream: new MediaStream([...cropped.getVideoTracks(), ...source.getAudioTracks()]),
    release() {
      clearInterval(timer)
      cropped.getTracks().forEach(track => track.stop())
      video.srcObject = null
    },
  }
}
