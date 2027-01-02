// Widths of Paperlogy Black in em, rounded up.
function glyphWidth(letter: string) {
  if (/[MWmw@]/.test(letter)) return 1.2
  if (/[A-Z]/.test(letter)) return 0.85
  if (/[\x20-\x7e]/.test(letter)) return 0.7
  return /[가-힣]/.test(letter) ? 0.88 : 1
}

/** The largest size in px that keeps a name on one line. Below `min`, the name wraps instead. */
export function nameSize(name: string, width: number, { min, max }: { min: number; max: number }) {
  const em = [...name].reduce((total, letter) => total + glyphWidth(letter), 0)
  return Math.max(min, Math.min(max, Math.floor(width / em)))
}
