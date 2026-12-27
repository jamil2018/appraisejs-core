import { createHash } from 'node:crypto'

import { inspectCiCheckout } from '@/lib/project-export/ci-checkout'
import { playwrightExportDirectory, playwrightProjectFingerprint } from '@/lib/project-export/playwright-project'
import type { ActiveProjectContext } from '@/services/target-project/target-project-service'
import { exportPlaywrightProject } from './playwright-project-export'
import { ServiceError } from '@/services/shared/errors'

type Project = Pick<ActiveProjectContext, 'id' | 'kind' | 'canonicalPath'>

function additions(files: ReadonlyMap<string, string>) {
  return [...files.keys()]
    .sort()
    .map(path => {
      const value = files.get(path)!
      const hasNewline = value.endsWith('\n')
      const lines = (hasNewline ? value.slice(0, -1) : value).split('\n')
      return [
        'diff --git a/' + path + ' b/' + path,
        'new file mode 100644',
        '--- /dev/null',
        '+++ b/' + path,
        '@@ -0,0 +' + (lines.length === 1 ? '1' : '1,' + lines.length) + ' @@',
        ...lines.map(line => '+' + line),
        ...(!hasNewline ? ['\\ No newline at end of file'] : []),
        '',
      ].join('\n')
    })
    .join('')
}

function describe(files: ReadonlyMap<string, string>) {
  const manifest = JSON.parse(files.get(playwrightExportDirectory + '/appraise-project.json')!) as {
    engine: 'playwright'
    browser: 'chromium'
    scenarios: { scenarioRevisionId: string; journeyId?: string; testCaseId: string; approvedStepIds: string[] }[]
    environmentVariables: string[]
    secretNames: string[]
  }
  return {
    manifest,
    exportFingerprint: playwrightProjectFingerprint(files),
    proposedPaths: [...files.keys()].sort(),
  }
}

export async function reviewCiSetup(
  project: Project,
  expectedExport: string,
  expectedReview?: string,
  exportProject: typeof exportPlaywrightProject = exportPlaywrightProject,
) {
  // Rechecks an export from the same project even when a destination is unavailable.
  const destination = () => {
    if (project.kind !== 'LOCAL_WORKSPACE' || !project.canonicalPath) return Promise.resolve(null)
    return inspectCiCheckout(project.canonicalPath).catch((error: unknown) => {
      if (!(error instanceof ServiceError)) throw error
      return error
    })
  }
  const before = await destination()
  const files = await exportProject(project.id)
  const summary = describe(files)
  if (summary.exportFingerprint !== expectedExport) return { status: 'stale' as const }

  const after = await destination()
  if (JSON.stringify(before) !== JSON.stringify(after)) return { status: 'stale' as const }
  if (!after || after instanceof ServiceError) {
    if (expectedReview) return { status: 'stale' as const }
    return {
      status: 'unavailable' as const,
      reason: after?.message ?? 'Set up CI review requires a registered local Git checkout.',
      ...summary,
    }
  }

  const { checkout, collisions, workflows, snapshot } = after
  const reviewFingerprint = createHash('sha256')
    .update(JSON.stringify({ ...summary, checkout, collisions, workflows, snapshot }))
    .digest('hex')
  if (expectedReview && reviewFingerprint !== expectedReview) return { status: 'stale' as const }
  return {
    status: collisions.length ? ('collision' as const) : ('ready' as const),
    ...summary,
    checkout,
    collisions,
    workflows,
    reviewFingerprint,
    diff: collisions.length ? null : additions(files),
    files,
  }
}
