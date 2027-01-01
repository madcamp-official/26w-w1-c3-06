export async function createFakeCamera() {
  const canvas = document.createElement('canvas')
  canvas.width = 960
  canvas.height = 640
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Canvas is unavailable')

  const paint = () => {
    const t = performance.now() / 1000
    const x = 480 + Math.sin(t * 2) * 80
    context.fillStyle = '#bda9ee'
    context.fillRect(0, 0, 960, 640)
    context.fillStyle = '#e5d8ff'
    context.beginPath()
    context.arc(x, 360, 270, 0, Math.PI * 2)
    context.fill()
    context.fillStyle = '#6542b2'
    context.beginPath()
    context.ellipse(x, 610, 165, 195, 0, 0, Math.PI * 2)
    context.fill()
    context.fillStyle = '#f2b799'
    context.beginPath()
    context.ellipse(x, 330, 92, 118, 0, 0, Math.PI * 2)
    context.fill()
    context.fillStyle = '#302050'
    for (const eye of [x - 33, x + 33]) {
      context.beginPath()
      context.arc(eye, 314, 7, 0, Math.PI * 2)
      context.fill()
    }
    context.beginPath()
    context.ellipse(x, 380, 24, 8 + Math.abs(Math.sin(t * 6)) * 15, 0, 0, Math.PI * 2)
    context.fill()
  }

  paint()
  const stream = canvas.captureStream(24)
  const timer = window.setInterval(paint, 40)
  const audio = new AudioContext()
  const oscillator = audio.createOscillator()
  const gain = audio.createGain()
  const destination = audio.createMediaStreamDestination()
  oscillator.frequency.value = 220
  gain.gain.value = 0.12
  oscillator.connect(gain).connect(destination)
  oscillator.start()
  void audio.resume().catch(() => undefined)
  stream.addTrack(destination.stream.getAudioTracks()[0])

  return {
    stream,
    release() {
      clearInterval(timer)
      stream.getTracks().forEach(track => track.stop())
      oscillator.stop()
      void audio.close().catch(() => undefined)
    },
  }
}
