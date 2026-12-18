export function splitLines(text: string) {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? []
}

export type DiffLine = { kind: ' ' | '+' | '-'; text: string; a: number; b: number }

function matchingLengths(old: string[], next: string[]) {
  const lcs = Array.from({ length: old.length + 1 }, () => new Uint16Array(next.length + 1))
  for (let a = old.length - 1; a >= 0; a--) {
    for (let b = next.length - 1; b >= 0; b--) {
      lcs[a][b] = old[a] === next[b] ? lcs[a + 1][b + 1] + 1 : Math.max(lcs[a + 1][b], lcs[a][b + 1])
    }
  }
  return lcs
}

function changeKind(old: string[], next: string[], lcs: Uint16Array[], a: number, b: number): DiffLine['kind'] {
  if (a === old.length) return '+'
  if (b === next.length) return '-'
  if (old[a] === next[b]) return ' '
  return lcs[a + 1][b] >= lcs[a][b + 1] ? '-' : '+'
}

const diffStep = { ' ': [1, 1], '+': [0, 1], '-': [1, 0] }

export function changedLines(old: string[], next: string[]): DiffLine[] {
  const lcs = matchingLengths(old, next)
  const lines: DiffLine[] = []
  let a = 0
  let b = 0
  while (a < old.length || b < next.length) {
    const kind = changeKind(old, next, lcs, a, b)
    lines.push({ kind, a, b, text: kind === '+' ? next[b] : old[a] })
    const [oldStep, newStep] = diffStep[kind]
    a += oldStep
    b += newStep
  }
  return lines
}
