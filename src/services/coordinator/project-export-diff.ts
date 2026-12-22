import { z } from 'zod'

// Never retain arbitrary text, even comments or short literals. The two
// original byte sequences exist only in memory while calculating edits.
const kinds = ['hidden', 'expected', 'base', 'report', 'step', 'title', 'location', 'navigate', 'finish'] as const
export const diffSchema = z
  .object({
    added: z.number().int().nonnegative(),
    removed: z.number().int().nonnegative(),
    edits: z
      .array(z.object({ side: z.enum(['+', '-']), line: z.number().int().positive(), kind: z.enum(kinds) }).strict())
      .max(60),
  })
  .strict()
export type ProjectDiff = z.infer<typeof diffSchema>
function classify(line: string): (typeof kinds)[number] {
  const value = line.trim()
  if (value.startsWith('const expected = ')) return 'expected'
  if (value.startsWith('const baseUrl = ')) return 'base'
  if (value.startsWith('const report = ')) return 'report'
  if (/^await step\(\d+, async \(\) => \{$/.test(value)) return 'step'
  if (value === 'const actual = await page.title()') return 'title'
  if (value === 'const actual = await currentUrl()') return 'location'
  if (value.startsWith('await page.goto(baseUrl,')) return 'navigate'
  if (value === '})') return 'finish'
  return 'hidden'
}
function split(bytes: Buffer) {
  const lines = bytes.toString('utf8').match(/[^\n]*\n|[^\n]+$/g) ?? []
  if (lines.length > 1000 || !Buffer.from(lines.join('')).equals(bytes)) throw new Error('Unsupported text')
  return lines
}
function alignment(a: string[], b: string[]) {
  const table = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1))
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--) {
      table[i][j] = a[i] === b[j] ? 1 + table[i + 1][j + 1] : Math.max(table[i + 1][j], table[i][j + 1])
    }
  return table
}
export function projectDiff(before: Buffer, after: Buffer): ProjectDiff {
  const a = split(before),
    b = split(after)
  const table = alignment(a, b)
  const edits: ProjectDiff['edits'] = []
  let i = 0,
    j = 0,
    added = 0,
    removed = 0
  while (i < a.length || j < b.length) {
    if (a[i] === b[j]) {
      i++
      j++
      continue
    }
    if (i < a.length && (j === b.length || table[i + 1][j] >= table[i][j + 1])) {
      edits.push({ side: '-', line: i + 1, kind: classify(a[i++]) })
      removed++
    } else {
      edits.push({ side: '+', line: j + 1, kind: classify(b[j++]) })
      added++
    }
  }
  // Preserve original line numbers, preferring recognizable generated code.
  const visible = edits.length <= 60 ? edits : edits.filter(e => e.kind !== 'hidden')
  return { added, removed, edits: (visible.length ? visible : edits).slice(-60) }
}
