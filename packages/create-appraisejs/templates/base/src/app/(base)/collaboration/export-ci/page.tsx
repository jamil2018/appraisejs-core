import { nativeCiIdentityCandidate } from '@/lib/engine-native/native-ci-identity-review'
import { nativeCiScopes, nativeCiExecutionChoice } from '@/lib/engine-native/ci-eligibility'
import { connection } from '@/services/automation-repository/store'
import { Download, GitBranch } from 'lucide-react'
import prisma from '@/config/db-config'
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
  if (process.env.APPRAISE_ENGINE_NATIVE_REVIEW === '1') {
    const candidates = await prisma.testRun.findMany({
      where: {
        targetProjectId: project.id,
        intent: 'INDEPENDENT',
        status: 'COMPLETED',
        result: 'PASSED',
        engineNativeQualification: {
          is: {
            status: 'COMPLETED',
            policyScope: { in: [...nativeCiScopes] },
          },
        },
      },
      select: {
        id: true,
        name: true,
        startedAt: true,
        engineNativeQualification: {
          select: {
            engine: true,
            artifactHash: true,
            policyScope: true,
            targetReviewJson: true,
            targetReviewHash: true,
            credentialMode: true,
            sessionIdentityApprovalHash: true,
            apiClientIdentityApprovalHash: true,
          },
        },
      },
      orderBy: [{ startedAt: 'desc' }, { id: 'asc' }],
      take: 25,
    })
    const runs = candidates.filter(
      run =>
        run.engineNativeQualification &&
        (nativeCiExecutionChoice(run.engineNativeQualification) ||
          nativeCiIdentityCandidate(run.engineNativeQualification)),
    )
    return (
      <div className="min-w-0 max-w-5xl space-y-4">
        <header className="space-y-1">
          <PageHeader>Export &amp; CI</PageHeader>
          <p className="text-sm text-muted-foreground">{project.displayName}</p>
        </header>
        <section aria-label="Reviewed native CI packages" className="space-y-4 rounded-xl border p-4">
          <h2 className="font-semibold">Reviewed native CI packages</h2>
          <p className="text-sm text-muted-foreground">
            Review a passing independent native run and download its exact executable files with a manual GitHub Actions
            workflow. No test generation or compilation occurs at export. The existing legacy project-wide compiler is
            not used here.
          </p>
          {runs.length ? (
            <ul className="space-y-2">
              {runs.map(run => (
                <li key={run.id} className="flex flex-wrap items-center justify-between gap-2 rounded border p-3">
                  <div>
                    <p className="font-medium">{run.name}</p>
                    <p className="text-xs text-muted-foreground">
                      Native {run.engineNativeQualification?.engine} ·{' '}
                      {run.engineNativeQualification?.artifactHash.slice(0, 19)}
                    </p>
                  </div>
                  <Button
                    variant="outline"
                    nativeButton={false}
                    render={<Link href={withProjectScope('/test-runs/' + run.id, project.id)} />}
                  >
                    Review source and CI package
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">
              No passing independent native run is available yet. Prepare and review the selected engine source from
              Create Run.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button nativeButton={false} render={<Link href={withProjectScope('/test-runs/create', project.id)} />}>
              Create reviewed run
            </Button>
            <Button
              variant="outline"
              nativeButton={false}
              render={<Link href={withProjectScope('/test-runs/ci', project.id)} />}
            >
              GitHub Actions status
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            Download only. Run the standard engine CLI on a review branch immediately. GitHub manual dispatch requires
            the workflow on the default branch after normal review and registration. No repository is changed, no
            workflow is dispatched, and the existing setup PR flow is not yet native.
          </p>
        </section>
      </div>
    )
  }
  const [preview, preference, saved] = await Promise.all([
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
    connection(project),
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
        {saved.destination || !project.canonicalPath ? (
          <>
            <p className="wrap-anywhere text-sm text-muted-foreground">
              {saved.destination
                ? 'Manage the GitHub Actions workflow for ' + saved.destination.repository + ' in Project defaults.'
                : 'Connect an automation repository to publish tests and an optional GitHub Actions workflow.'}
            </p>
            <Button
              nativeButton={false}
              render={<Link href={scoped(saved.destination ? '/settings/project' : '/collaboration/repository')} />}
            >
              {saved.destination ? 'Project defaults' : 'Open Repository'}
            </Button>
          </>
        ) : (
          <>
            {preference ? (
              <p className="wrap-anywhere text-sm text-muted-foreground">
                Saved destination {preference.repository} · {preference.branch}.
              </p>
            ) : null}
            <p className="wrap-anywhere text-sm text-muted-foreground">
              Review adding{' '}
              <code className="rounded bg-muted px-1 py-0.5 text-xs text-foreground">{playwrightWorkflowPath}</code> and{' '}
              <code className="rounded bg-muted px-1 py-0.5 text-xs text-foreground">{playwrightExportDirectory}/</code>{' '}
              to the checkout before creating a setup pull request.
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
                <Button
                  variant="outline"
                  nativeButton={false}
                  render={<Link href={scoped('/collaboration/repository')} />}
                >
                  Open Repository
                </Button>
              ) : (
                <p role="status" className="text-sm text-muted-foreground">
                  Setup requires a registered local checkout.
                </p>
              )}
              <Link className={link} prefetch={false} href={scoped('/test-runs/ci')}>
                GitHub Actions status in Test Runs
              </Link>
            </div>
          </>
        )}
      </section>
    </div>
  )
}
