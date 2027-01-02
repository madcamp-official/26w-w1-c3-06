import { emotions, type Emotion } from '../game/emotions'

const sizes = [[32, 58], [62, 105], [150, 190]] as const
// Phones shrink everything, so their small faces start out larger.
const phoneSizes = [[46, 64], [72, 112], [150, 190]] as const
const isPhone = (width: number, height: number) => Math.min(width, height) < 600

export interface HomeFace {
  emotion: Emotion
  diameter: number
  lane: number
  tilt: number
  drift: number
}

export function drawHomeFaces(width: number, height: number, random = Math.random): HomeFace[] {
  const phone = isPhone(width, height)
  const capacity = Math.max(phone ? 32 : 24, Math.round(38 * Math.min(1, width / 1280, height / 832)))
  const faceCount = capacity - Math.floor(random() * 5)
  const large = 2 + Math.floor(random() * 2)
  const medium = Math.round(faceCount * (0.22 + random() * 0.1))
  const bands = [faceCount - large - medium, medium, large].flatMap((count, index) =>
    Array.from({ length: count }, () => (phone ? phoneSizes : sizes)[index]))
  const pool = [...emotions]
  const lanes = Array.from({ length: faceCount }, (_, index) => index)
  return Array.from({ length: faceCount }, () => {
    const [emotion] = pool.splice(Math.floor(random() * pool.length), 1)
    const [lane] = lanes.splice(Math.floor(random() * lanes.length), 1)
    const [[min, max]] = bands.splice(Math.floor(random() * bands.length), 1)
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
  const pileHeight = Math.min(height * 0.32, clearance * 0.85)
  const phone = isPhone(width, height)
  const areaBudget = width * pileHeight * (phone ? 0.72 : 0.5)
  const area = faces.reduce((total, face) => total + Math.PI * (face.diameter / 2) ** 2, 0)
  const largest = Math.max(...faces.map(face => face.diameter))
  const maxDiameter = phone
    ? Math.min(width * 0.32, clearance * 0.62)
    : Math.min(width * 0.25, clearance * 0.62 * Math.min(1, width / 1280))
  return Math.min(1.22, Math.sqrt(areaBudget / area), maxDiameter / largest)
}
