import { emotions, type Emotion } from '../game/emotions'

const faceCount = 19
const sizes = [[58, 86], [96, 126], [132, 176]] as const

export interface HomeFace {
  emotion: Emotion
  diameter: number
  lane: number
  tilt: number
  drift: number
}

export function drawHomeFaces(random = Math.random): HomeFace[] {
  const pool = [...emotions]
  const lanes = Array.from({ length: faceCount }, (_, index) => index)
  return Array.from({ length: faceCount }, (_, index) => {
    const [emotion] = pool.splice(Math.floor(random() * pool.length), 1)
    const [lane] = lanes.splice(Math.floor(random() * lanes.length), 1)
    const [min, max] = sizes[index % sizes.length]
    return {
      emotion,
      diameter: min + random() * (max - min),
      lane: (lane + 0.2 + random() * 0.6) / faceCount,
      tilt: (random() - 0.5) * 0.65,
      drift: (random() - 0.5) * 2,
    }
  })
}

export function homeFaceScale(faces: readonly HomeFace[], width: number, height: number, clearance: number) {
  const pileHeight = Math.min(height * 0.32, clearance * 0.8)
  const areaBudget = width * pileHeight * 0.44
  const area = faces.reduce((total, face) => total + Math.PI * (face.diameter / 2) ** 2, 0)
  const largest = Math.max(...faces.map(face => face.diameter))
  return Math.min(1.4, Math.sqrt(areaBudget / area), clearance * 0.44 / largest, width * 0.25 / largest)
}
