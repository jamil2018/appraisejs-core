import { Download, GitBranch } from 'lucide-react'
import Link from 'next/link'

import PageHeader from '@/components/typography/page-header'
import { Button } from '@/components/ui/button'
import { requireActiveProject } from '@/lib/active-project'
import { withProjectScope } from '@/lib/project-scope'
import {
  playwrightExportDirectory,
  playwrightProjectFingerprint,
  playwrightWorkflowPath,
} from '@/lib/project-export/playwright-project'
import { playwrightSetupReviewHref } from '@/lib/project-export/playwright-export-links'
import { previewPlaywrightProject, type PlaywrightExportIssue } from '@/services/coordinator/playwright-project-export'
import { readGithubSetupPreference } from '@/services/github-setup/preferences'
import { ServiceError } from '@/services/shared/errors'

import { ExportContents } from './changes-panel'

export const metadata = { title: 'Export & CI' }

export default async function PlaywrightExportPage({ searchParams }: { searchParams: Promise<{ project?: string }> }) {
  const query = await searchParams
  const project = await requireActiveProject(typeof query.project === 'string' ? query.project : undefined)
  const [preview, preference] = await Promise.all([
    previewPlaywrightProject(project.id).catch((error: unknown) => {
      if (!(error instanceof ServiceError)) throw error
      if (!Array.isArray(error.details?.issues)) {
        if (error.code !== 'CONFLICT') throw error
        return { issues: [], empty: false, reason: error.message }
      }
      return {
        issues: error.details.issues as PlaywrightExportIssue[],
        empty: error.details.empty === true,
      }
    }),
    readGithubSetupPreference(project).catch(() => null),
  ])
  const scoped = (path: string) => withProjectScope(path, project.id)
  const source = ({ journeyId, testCaseId }: { journeyId?: string; testCaseId?: string }) =>
    scoped(
      journeyId
        ? '/quality-journeys/' + encodeURIComponent(journeyId)
        : testCaseId
          ? '/test-cases/modify/' + encodeURIComponent(testCaseId)
          : '/authoring',
    )
  const fingerprint = 'files' in preview ? playwrightProjectFingerprint(preview.files) : null
  const link = 'app-focus rounded text-sm text-primary underline underline-offset-4'
  return (
    <div className="min-w-0 max-w-5xl space-y-4">
      <header className="space-y-1">
        <PageHeader>Export &amp; CI</PageHeader>
        <p className="wrap-anywhere text-sm text-muted-foreground">{project.displayName}</p>
      </header>
      <section
        className="min-w-0 space-y-4 rounded-xl border border-border/60 bg-card/35 p-4 sm:p-5"
        aria-labelledby="download-tests"
      >
        <h2 id="download-tests" className="flex items-center gap-2 font-semibold">
          <Download className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          Download tests
        </h2>
        <p className="text-sm text-muted-foreground">
          Export approved Journey tests and the tests you saved yourself as a standalone Playwright ZIP. A GitHub
          connection is optional.
        </p>
        {'reason' in preview && preview.reason && (
          <p role="status" className="text-sm text-muted-foreground">
            {preview.reason}
          </p>
        )}
        <ExportContents
          changes={
            'issues' in preview
              ? preview.empty
                ? { status: 'empty' }
                : {
                    status: 'blocked',
                    issues: preview.issues.map(({ scenarioId, title, reason, ...from }) => ({
                      scenarioId,
                      title,
                      reason,
                      href: source(from),
                    })),
                  }
              : {
                  status: 'ready',
                  scenarios: preview.scenarios.map(({ scenarioRevisionId, title, intent, changesData, ...from }) => ({
                    scenarioRevisionId,
                    title,
                    intent,
                    changesData,
                    href: source(from),
                  })),
                  leftOut: preview.leftOut.map(({ scenarioId, title, reason, ...from }) => ({
                    scenarioId,
                    title,
                    reason,
                    href: source(from),
                  })),
                }
          }
        />
        {fingerprint ? (
          <Button
            nativeButton={false}
            render={<a href={scoped('/api/authoring/playwright-export?review=' + fingerprint)} />}
          >
            Download tests
          </Button>
        ) : (
          <Button variant="outline" nativeButton={false} render={<Link href={scoped('/authoring')} />}>
            Open scenarios
          </Button>
        )}
      </section>
      <section
        className="min-w-0 space-y-4 rounded-xl border border-border/60 bg-card/35 p-4 sm:p-5"
        aria-labelledby="setup-actions"
      >
        <h2 id="setup-actions" className="flex items-center gap-2 font-semibold">
          <GitBranch className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          GitHub Actions
        </h2>
        {preference ? (
          <p className="wrap-anywhere text-sm text-muted-foreground">
            Saved destination {preference.repository} · {preference.branch}.
          </p>
        ) : null}
        <p className="wrap-anywhere text-sm text-muted-foreground">
          Review adding{' '}
          <code className="rounded bg-muted px-1 py-0.5 text-xs text-foreground">{playwrightWorkflowPath}</code> and{' '}
          <code className="rounded bg-muted px-1 py-0.5 text-xs text-foreground">{playwrightExportDirectory}/</code> to
          the checkout before creating a setup pull request.
        </p>
        <div className="flex flex-wrap items-center gap-3">
          {!fingerprint ? (
            <p
              role="status"
              className="basis-full rounded-lg border border-warning-border bg-warning-surface px-3 py-2 text-sm text-foreground"
            >
              Resolve the test export requirements above before setting up GitHub Actions.
            </p>
          ) : (preference || project.normalizedRemoteOrigin) && project.canonicalPath ? (
            <Button
              variant="outline"
              nativeButton={false}
              render={<Link prefetch={false} href={playwrightSetupReviewHref(project.id, fingerprint)} />}
            >
              Set up GitHub Actions
            </Button>
          ) : !preference ? (
            <Button variant="outline" nativeButton={false} render={<Link href={scoped('/collaboration/repository')} />}>
              Open Repository
            </Button>
          ) : (
            <p role="status" className="text-sm text-muted-foreground">
              Setup requires approved tests and a registered local checkout.
            </p>
          )}
          <Link className={link} prefetch={false} href={scoped('/test-runs/ci')}>
            GitHub Actions status in Test Runs
          </Link>
        </div>
      </section>
    </div>
  )
}
