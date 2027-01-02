export function frameTime(clipSeconds: number, index: number, count: number, loopSeconds: number): number {
  const duration = Math.min(clipSeconds, loopSeconds)
  const interval = loopSeconds / count
  const start = (clipSeconds - duration) / 2
  return start + Math.min((index + 0.5) * interval, duration - Math.min(interval, duration) / 2)
}
