import { createHash } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import type { SourceCache } from './source-impact'
import { repositoryHead, repositorySignals, words, type RepositorySignal } from './repository-signals'

type Db = Prisma.TransactionClient
type Baseline = {
  caseId: string
  runId: string
  rootHash: string | null
  revision: string | null
  started: number
  verified: number
}
async function baselines(db: Db, project: string) {
  // Rank executions before checking provenance. A newer gap must never resurrect an older SHA.
  return db.$queryRaw<Baseline[]>`WITH runs AS (
    SELECT c.id AS caseId,r.id AS runId,v.rootHash,v.revision,
      coalesce(a.startedAt,v.capturedAt,r.startedAt) AS t,
      CASE WHEN r.evidenceHealth='valid' AND EXISTS (
        SELECT 1 FROM "ReportTestCase" link JOIN "Report" rep ON rep.id=link.reportId
        WHERE link.testRunTestCaseId=l.id AND link.testCaseId=c.id AND rep.testRunId=r.id AND rep.targetProjectId=${project}
      ) THEN 1 ELSE 0 END AS verified
    FROM "TestRunTestCase" l JOIN "TestRun" r ON r.id=l.testRunId
    JOIN "TestCase" c ON c.id=l.testCaseId LEFT JOIN "TestSuite" s ON s.id=l.testSuiteId
    LEFT JOIN "TestRunRepositoryRevision" v ON v.testRunId=r.id
    LEFT JOIN "RuntimeCapsuleExecutionAttempt" a ON a.testRunId=r.id
    WHERE r.targetProjectId=${project} AND c.targetProjectId=${project} AND (l.testSuiteId IS NULL OR s.targetProjectId=${project})
      AND r.status='COMPLETED' AND l.status='COMPLETED' AND l.result IN ('PASSED','FAILED')
      AND c.archivedAt IS NULL
  ), timed AS (SELECT *, CASE WHEN typeof(t)='text' THEN round((julianday(t)-2440587.5)*86400000) ELSE t END AS started FROM runs)
  SELECT caseId,runId,rootHash,revision,CAST(started AS REAL) AS started,CAST(verified AS REAL) AS verified FROM
    (SELECT *,row_number() OVER (PARTITION BY caseId ORDER BY started DESC,runId DESC) AS rank FROM timed)
    WHERE rank=1 ORDER BY caseId`
}

export async function repository(db: Db, targetProjectId: string, selected?: Set<string>) {
  const project = await db.targetProject.findUniqueOrThrow({
    where: { id: targetProjectId },
    select: { kind: true, canonicalPath: true },
  })
  const root = project.kind === 'LOCAL_WORKSPACE' ? project.canonicalPath : null
  const head = await repositoryHead(root)
  const rootHash = root && createHash('sha256').update(root).digest('hex')
  const rows = head ? await baselines(db, targetProjectId) : []
  const byCase = new Map(rows.map(row => [row.caseId, row]))
  const empty = await repositorySignals(root, null, head)
  const cache: SourceCache = new Map()
  const ranges = new Map<string, RepositorySignal>()
  const key = (row: Baseline) => row.revision ?? String(row.started)
  const usable = (row: Baseline) =>
    row.verified && (row.rootHash === null || (row.rootHash === rootHash && row.revision))
  const pending = [
    ...new Map(
      rows.filter(row => usable(row) && (!selected || selected.has(row.caseId))).map(row => [key(row), row]),
    ).values(),
  ]
  async function worker() {
    for (let row = pending.pop(); row; row = pending.pop()) {
      ranges.set(
        key(row),
        await repositorySignals(root, { commit: row.revision, startedAt: new Date(row.started) }, head, cache),
      )
    }
  }
  await Promise.all([worker(), worker(), worker()])
  function lookup(id: string) {
    const row = byCase.get(id)
    if (!row) return empty
    if (!usable(row))
      return { ...empty, summary: 'The latest execution lacks verified report evidence or a matching local revision.' }
    return ranges.get(key(row)) ?? empty
  }
  return {
    head,
    summary: head
      ? 'Changes since each test ran. Check the highlighted tests first. Static imports indicate possible impact, not a confirmed regression.'
      : 'No local Git history available for this project.',
    async checkHead() {
      if (root && head !== (await repositoryHead(root))) throw Error('Repository changed')
    },
    async recheck(tx: Db) {
      if (head && JSON.stringify(rows) !== JSON.stringify(await baselines(tx, targetProjectId)))
        throw Error('Test history changed')
    },
    identity(id: string) {
      const signal = lookup(id)
      return { runId: byCase.get(id)?.runId, baseline: signal.baseline, estimated: signal.estimated, head }
    },
    signals(id: string) {
      const signal = lookup(id)
      return signal.estimated ? empty : signal
    },
    describe(item: {
      id: string
      title: string
      module: { name: string }
      suiteNames: string[]
      testTerms: Set<string>
    }) {
      const signal = lookup(item.id)
      const terms = words([item.module.name, item.title, ...item.suiteNames].join(' '))
      const changes = signal.changes.map(({ path, kind, commit, terms: subject, impact }) => {
        const evidence = impact?.evidence
        const trace = evidence && [...terms, ...item.testTerms].map(term => evidence.get(term)).find(Boolean)
        const metadata = [...words(path), ...subject].some(w => terms.has(w))
        const reason =
          trace?.via === 'dependency'
            ? 'Import path · ' + trace.chain.join(' → ')
            : trace
              ? 'Matching code in the ' +
                (trace.side === 'before' ? 'previous' : 'updated') +
                ' version, line ' +
                trace.line
              : metadata
                ? 'File name or commit subject match'
                : undefined
        return {
          path,
          kind,
          commit,
          matched: !!reason,
          reason,
          sourceMatch: !!trace,
          stats: impact ? '+' + impact.added + ' −' + impact.removed : undefined,
        }
      })
      return {
        id: item.id,
        title: item.title,
        module: item.module.name,
        runId: byCase.get(item.id)?.runId,
        summary: signal.summary,
        changes,
        affected: changes.some(change => change.sourceMatch),
      }
    },
  }
}
