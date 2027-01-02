const maxLength = 16

/** Repeated names become 지우, 지우2, 지우3. Names that someone typed themselves stay as they are. */
export function distinctNames(typed: readonly string[]): string[] {
  const names = typed.map(name => name.trim())
  const taken = new Set(names)
  const seen = new Set<string>()
  return names.map(name => {
    if (!seen.has(name)) {
      seen.add(name)
      return name
    }
    for (let number = 2; ; number++) {
      const suffix = String(number)
      const candidate = Array.from(name).slice(0, maxLength - suffix.length).join('') + suffix
      if (!taken.has(candidate)) {
        taken.add(candidate)
        return candidate
      }
    }
  })
}
