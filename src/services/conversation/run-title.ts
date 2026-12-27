import type { Prisma } from '@prisma/client'
import { formatDateTime } from '@/lib/utils'

/** What a person needs to recognize a run. A Journey names its runs by internal ID, so use its tests instead. */
export const runTitleSelect = {
  name: true,
  intent: true,
  completedAt: true,
  testCases: { orderBy: { id: 'asc' }, take: 1, select: { testCase: { select: { title: true } } } },
  _count: { select: { testCases: true } },
} satisfies Prisma.TestRunSelect

type TitledRun = Prisma.TestRunGetPayload<{ select: typeof runTitleSelect }>

export function runName(run: TitledRun) {
  if (run.intent !== 'QUALITY_JOURNEY') return run.name
  const first = run.testCases[0]?.testCase.title
  if (!first) return 'Journey test run'
  const others = run._count.testCases - 1
  return others > 0 ? `${first} and ${others} more` : first
}

/** Runs often share a name, so say when each one finished. */
export function runTitle(run: TitledRun) {
  return `${runName(run).slice(0, 460)} · ${run.completedAt ? formatDateTime(run.completedAt) : 'not finished'}`
}

/** Generated steps end with the operation that ran them, such as “[operation 6: assert text]”. */
export function stepName(name: string) {
  return name.replace(/ \[operation \d+: [^\]]*\]$/, '')
}
