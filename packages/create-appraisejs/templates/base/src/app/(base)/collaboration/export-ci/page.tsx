import Link from 'next/link'

import PageHeader from '@/components/typography/page-header'
import { Button } from '@/components/ui/button'
import { requireActiveProject, requireActiveProjectForMutation } from '@/lib/active-project'
import { withProjectScope } from '@/lib/project-scope'
import { playwrightProjectFingerprint } from '@/lib/project-export/playwright-project'
import { playwrightSetupReviewHref } from '@/lib/project-export/playwright-export-links'
import { previewPlaywrightProject } from '@/services/coordinator/playwright-project-export'
import {
  confirmBranchChange,
  reviewBranchChanges,
  type BranchActionResult,
} from '@/services/github-setup/branch-changes'
import { verifyLandCheckout } from '@/lib/repository-collaboration/land-review'
import { landRehearsalEnabled, reviewLandRehearsal } from '@/services/github-setup/land-rehearsal'
import { ServiceError } from '@/services/shared/errors'

import { ChangesPanel } from './changes-panel'

export default async function PlaywrightExportPage({ searchParams }: { searchParams: Promise<{ project?: string }> }) {
  const project = await requireActiveProject((await searchParams).project)
  const [{ card: branch, fingerprint: branchReview }, land] = await Promise.all([
    reviewBranchChanges(
      project,
      landRehearsalEnabled()
        ? async (path, head) => {
            await verifyLandCheckout(path, head)
          }
        : undefined,
    ),
    reviewLandRehearsal(project),
  ])
  const landEndpoint = withProjectScope('/api/authoring/land-review', project.id)
  const setupHref = withProjectScope('/collaboration/github', project.id)
  async function applyBranch(form: FormData): Promise<BranchActionResult> {
    'use server'
    if (!branch.next || form.getAll('confirmation').length !== 1 || form.get('confirmation') !== branch.next)
      return { status: 'stale' }
    const active = () => requireActiveProjectForMutation(project.id)
    try {
      return await confirmBranchChange(project, branchReview, form.get('confirmation'), active)
    } catch {
      return { status: 'unknown' }
    }
  }
  const preview = await previewPlaywrightProject(project.id).catch((error: unknown) => {
    if (!(error instanceof ServiceError) || !Array.isArray(error.details?.issues)) throw error
    return {
      issues: error.details.issues as { scenarioId: string; reason: string }[],
      empty: error.details.empty === true,
    }
  })
  const back = withProjectScope('/authoring', project.id)
  if ('issues' in preview) {
    return (
      <section className="min-w-0 space-y-4">
        <PageHeader>Export &amp; CI</PageHeader>
        <ChangesPanel
          key={project.id}
          authoringHref={back}
          branch={branch}
          setupHref={setupHref}
          applyBranch={applyBranch}
          land={land}
          landEndpoint={landEndpoint}
          changes={preview.empty ? { status: 'empty' } : { status: 'blocked', issues: preview.issues }}
        />
      </section>
    )
  }

  const fingerprint = playwrightProjectFingerprint(preview.files)
  const scenarios = preview.scenarios.map(({ journeyId, ...scenario }) => ({
    ...scenario,
    href: withProjectScope('/quality-journeys/' + encodeURIComponent(journeyId), project.id),
  }))
  return (
    <section className="min-w-0 space-y-4">
      <Link className="app-focus text-sm text-info underline" href={withProjectScope('/collaboration', project.id)}>
        Back to Integrations
      </Link>
      <PageHeader>Export &amp; CI</PageHeader>
      <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(19rem,25rem)]">
        <div className="min-w-0 space-y-3">
          <p>
            {scenarios.length} {scenarios.length === 1 ? 'approved scenario' : 'approved scenarios'}. The standalone
            download includes Playwright, its lockfile and a GitHub Actions workflow. A GitHub connection is optional
            for downloading.
          </p>
          <Button
            nativeButton={false}
            render={<a href={withProjectScope('/api/authoring/playwright-export?review=' + fingerprint, project.id)} />}
          >
            Download Playwright project
          </Button>
        </div>
        <ChangesPanel
          key={project.id}
          authoringHref={back}
          branch={branch}
          setupHref={setupHref}
          applyBranch={applyBranch}
          land={land}
          landEndpoint={landEndpoint}
          changes={{ status: 'ready', scenarios, setupHref: playwrightSetupReviewHref(project.id, fingerprint) }}
        />
      </div>
    </section>
  )
}
