import { expect, it } from 'vitest'
import { emotions } from '../game/emotions'
import { drawHomeFaces, homeFaceScale } from './homeEmotionLayout'

it('draws 19 distinct emotions and spreads the drops across the window', () => {
  for (const emotion of emotions) {
    const faces = drawHomeFaces(() => (emotion.id - 0.5) / emotions.length)
    expect(faces).toHaveLength(19)
    expect(faces[0].emotion).toBe(emotion)
    expect(new Set(faces.map(face => face.emotion)).size).toBe(19)
    expect(new Set(faces.map(face => Math.floor(face.lane * 19))).size).toBe(19)
    expect(faces.every(face => emotions.includes(face.emotion))).toBe(true)
  }
})

it('varies the diameters within three balanced groups', () => {
  const smallest = drawHomeFaces(() => 0).map(face => face.diameter)
  const largest = drawHomeFaces(() => 0.999).map(face => face.diameter)

  expect(smallest.filter(diameter => diameter < 90)).toHaveLength(7)
  expect(smallest.filter(diameter => diameter >= 90 && diameter < 130)).toHaveLength(6)
  expect(smallest.filter(diameter => diameter >= 130)).toHaveLength(6)
  expect(largest.every((diameter, index) => diameter > smallest[index])).toBe(true)
  expect(largest.filter(diameter => diameter < 90)).toHaveLength(7)
  expect(largest.filter(diameter => diameter >= 90 && diameter < 130)).toHaveLength(6)
  expect(largest.filter(diameter => diameter >= 130)).toHaveLength(6)
})

it('fits the group into the available pile area while keeping the relative sizes', () => {
  const faces = drawHomeFaces(() => 0.999)
  const viewports = [[1920, 1080, 400], [1280, 832, 308], [1024, 640, 210], [390, 740, 180], [640, 380, 70]]
  const scales = viewports.map(([width, height, clearance]) => {
    const scale = homeFaceScale(faces, width, height, clearance)
    const diameters = faces.map(face => face.diameter * scale)
    const area = diameters.reduce((total, diameter) => total + Math.PI * (diameter / 2) ** 2, 0)

    expect(scale).toBeGreaterThan(0)
    expect(area / width).toBeLessThanOrEqual(Math.min(height * 0.32, clearance * 0.8) * 0.44 + 1e-8)
    expect(Math.max(...diameters)).toBeLessThan(clearance)
    return scale
  })
  expect(scales).toEqual([...scales].sort((left, right) => right - left))
})
