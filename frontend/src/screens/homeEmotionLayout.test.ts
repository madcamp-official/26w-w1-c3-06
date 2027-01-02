import { expect, it } from 'vitest'
import { emotions } from '../game/emotions'
import { drawHomeFaces, homeFaceScale } from './homeEmotionLayout'

it('can draw every catalog entry and releases distinct faces across the window', () => {
  for (const emotion of emotions) {
    const values = [0.5, 0.5, 0.5, (emotion.id - 0.5) / emotions.length]
    const faces = drawHomeFaces(1280, 832, () => values.shift() ?? 0.5)
    expect(faces[0].emotion).toBe(emotion)
    expect(new Set(faces.map(face => face.emotion)).size).toBe(faces.length)
    expect(new Set(faces.map(face => Math.floor(face.lane * faces.length))).size).toBe(faces.length)
    expect(faces.every(face => emotions.includes(face.emotion))).toBe(true)
  }
})

it('varies the count and size mix while keeping small faces in the majority', () => {
  function distribution(random: () => number) {
    const faces = drawHomeFaces(1280, 832, random)
    const diameters = faces.map(face => face.diameter)
    const small = diameters.filter(diameter => diameter >= 32 && diameter <= 58)
    const medium = diameters.filter(diameter => diameter >= 62 && diameter <= 105)
    const large = diameters.filter(diameter => diameter >= 150 && diameter <= 190)
    expect(small.length + medium.length + large.length).toBe(faces.length)
    expect(small.length).toBeGreaterThan(faces.length / 2)
    expect(medium.length).toBeGreaterThanOrEqual(7)
    expect(large.length).toBeGreaterThanOrEqual(2)
    expect(large.length).toBeLessThanOrEqual(3)
    return { count: faces.length, minimum: Math.min(...diameters), maximum: Math.max(...diameters), large: large.length }
  }

  const smallest = distribution(() => 0)
  const largest = distribution(() => 0.999)
  expect(smallest.count).toBe(38)
  expect(largest.count).toBe(34)
  expect(smallest.minimum).toBe(32)
  expect(largest.maximum).toBeCloseTo(190, 0)
  expect(smallest.large).toBe(2)
  expect(largest.large).toBe(3)
})

it('uses fewer faces in smaller windows and caps the total visible area', () => {
  const viewports = [[1920, 1080, 432], [1280, 832, 308], [1024, 640, 212], [390, 740, 180]]
  const counts = viewports.map(([width, height, clearance]) => {
    const faces = drawHomeFaces(width, height, () => 0.999)
    const scale = homeFaceScale(faces, width, height, clearance)
    const diameters = faces.map(face => face.diameter * scale)
    const area = diameters.reduce((total, diameter) => total + Math.PI * (diameter / 2) ** 2, 0)

    expect(scale).toBeGreaterThan(0)
    expect(area / width).toBeLessThanOrEqual(Math.min(height * 0.32, clearance * 0.85) * (width < 600 ? 0.72 : 0.5) + 1e-8)
    expect(Math.max(...diameters)).toBeLessThanOrEqual(clearance * 0.62 + 1e-8)
    return faces.length
  })
  expect(counts).toEqual([34, 34, 25, 28])
})

it('draws 28 to 32 faces on phones', () => {
  for (const [width, height] of [[390, 844], [360, 640], [844, 390]]) {
    expect(drawHomeFaces(width, height, () => 0)).toHaveLength(32)
    expect(drawHomeFaces(width, height, () => 0.999)).toHaveLength(28)
  }
})
