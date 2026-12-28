import Link from 'next/link'

import { BackLink } from '@/components/navigation/back-link'
import PageHeader from '@/components/typography/page-header'
import { Button } from '@/components/ui/button'
import { requireActiveProject, requireActiveProjectForMutation } from '@/lib/active-project'
import { playwrightExportPath, playwrightSetupReviewHref } from '@/lib/project-export/playwright-export-links'
import { portableTargetVariable } from '@/lib/native-compiler/compiler'
import { withProjectScope } from '@/lib/project-scope'
import { playwrightExportDirectory, playwrightWorkflowPath } from '@/lib/project-export/playwright-project'
import { confirmCiSetupPr } from '@/services/coordinator/ci-setup-pr'
import { configuredGithubCiSetup } from '@/services/coordinator/github-ci-setup'
import { reviewCiSetup } from '@/services/coordinator/ci-setup-review'
import { configuredLocalGithubDraft, localGithubDraftRequested } from '@/services/github-setup/gh-draft'
import { ServiceError } from '@/services/shared/errors'

import { ConfirmDraft } from './confirm-draft'

const fingerprint = /^[a-f0-9]{64}$/

export const metadata = { title: 'Set up Export & CI' }

export default async function SetupCiPage({
  searchParams,
}: {
  searchParams: Promise<{ project?: string; export?: string; review?: string }>
}) {
  const query = await searchParams
  const project = await requireActiveProject(typeof query.project === 'string' ? query.project : undefined)
  const back = withProjectScope(playwrightExportPath, project.id)
  const valid =
    query.project === project.id &&
    typeof query.export === 'string' &&
    fingerprint.test(query.export) &&
    (query.review === undefined || (typeof query.review === 'string' && fingerprint.test(query.review)))
  const preview = valid
    ? await reviewCiSetup(project, query.export!, query.review).catch((error: unknown) => {
        if (!(error instanceof ServiceError)) throw error
        return { status: 'stale' as const }
      })
    : { status: 'stale' as const }

  const ready = preview.status === 'ready' && 'checkout' in preview ? preview : null
  const useLocalCli = localGithubDraftRequested()
  const configured = ready
    ? useLocalCli
      ? ready.workflows.length
        ? null
        : await configuredLocalGithubDraft(
            project,
            ready.checkout.branch,
            ready.checkout.commit,
            async () => project,
          ).catch(() => null)
      : configuredGithubCiSetup(project.id, ready.checkout.branch)
    : null
  const approval =
    ready && configured
      ? {
          ...configured.destination,
          cliIdentity: 'identity' in configured ? configured.identity : null,
          baseCommit: ready.checkout.commit,
          useLocalCli,
          exportFingerprint: ready.exportFingerprint,
          reviewFingerprint: ready.reviewFingerprint,
        }
      : null

  async function submitDraft(_state: unknown, formData: FormData) {
    'use server'
    if (
      !approval ||
      formData.getAll('confirmation').length !== 1 ||
      formData.get('confirmation') !== 'CREATE_DRAFT_SETUP_PR'
    ) {
      return { error: 'Explicitly confirm the reviewed GitHub draft pull request.' }
    }
    try {
      const active = await requireActiveProjectForMutation(approval.projectId)
      if (localGithubDraftRequested() !== approval.useLocalCli) {
        return { error: 'The GitHub connection changed. Open a fresh review.' }
      }
      const configured = approval.useLocalCli
        ? await configuredLocalGithubDraft(active, approval.baseBranch, approval.baseCommit, () =>
            requireActiveProjectForMutation(approval.projectId),
          )
        : configuredGithubCiSetup(active.id, approval.baseBranch)
      if (
        !configured ||
        ('identity' in configured ? configured.identity : null) !== approval.cliIdentity ||
        configured.destination.repositoryId !== approval.repositoryId ||
        configured.destination.repository !== approval.repository
      ) {
        return { error: 'The authorized GitHub destination changed. Open a fresh review.' }
      }
      const result = await confirmCiSetupPr(
        active,
        {
          action: 'CREATE_DRAFT_SETUP_PR',
          exportFingerprint: approval.exportFingerprint,
          reviewFingerprint: approval.reviewFingerprint,
        },
        configured.transport,
      )
      return { number: result.draftId, branch: result.branch, commit: result.commit, status: result.status }
    } catch (error) {
      return { error: error instanceof ServiceError ? error.message : 'The GitHub draft could not be verified.' }
    }
  }

  return (
    <section className="space-y-4">
      <BackLink href={back}>Back to Playwright export</BackLink>
      <PageHeader>Set up CI</PageHeader>
      <p className="text-sm text-muted-foreground">
        Review GitHub Actions setup against your local checkout. This review is read-only.
      </p>
      {preview.status === 'stale' ? (
        <p
          role="alert"
          className="rounded-lg border border-warning-border bg-warning-surface px-3 py-2 text-sm text-foreground"
        >
          The export or destination changed or could not be verified. Open a fresh Playwright export review.
        </p>
      ) : (
        <>
          {'checkout' in preview ? (
            <>
              <h2 className="text-lg font-semibold">Destination checkout</h2>
              <dl className="grid gap-2 break-all text-sm">
                <div>
                  <dt className="font-medium">Repository</dt>
                  <dd>{preview.checkout.repository}</dd>
                </div>
                <div>
                  <dt className="font-medium">Checkout path</dt>
                  <dd>
                    <code>{preview.checkout.path}</code>
                  </dd>
                </div>
                <div>
                  <dt className="font-medium">Base branch</dt>
                  <dd>
                    <code>{preview.checkout.branch}</code>
                  </dd>
                </div>
              </dl>
              <details>
                <summary className="app-focus cursor-pointer font-medium">Exact base revision</summary>
                <code className="break-all text-sm">{preview.checkout.commit}</code>
              </details>
              <h2 className="text-lg font-semibold">Existing workflows</h2>
              {preview.workflows.length ? (
                <ul className="list-disc pl-6">
                  {preview.workflows.map(path => (
                    <li key={path}>
                      <code>{path}</code>
                    </li>
                  ))}
                </ul>
              ) : (
                <p>No existing workflow files were found.</p>
              )}
              {preview.status === 'collision' ? (
                <>
                  <p role="alert">Setup is blocked by destination collisions.</p>
                  <ul className="list-disc pl-6">
                    {preview.collisions.map(path => (
                      <li key={path}>
                        <code>{path}</code>
                      </li>
                    ))}
                  </ul>
                </>
              ) : (
                <>
                  <p role="status">
                    {query.review
                      ? 'Checkout and export still match the reviewed snapshot.'
                      : 'No destination collisions found.'}
                  </p>
                  <details>
                    <summary className="app-focus cursor-pointer font-medium">Proposed diff</summary>
                    <pre className="max-h-[32rem] overflow-auto rounded-md border p-3 text-xs">{preview.diff}</pre>
                  </details>
                </>
              )}
              <Button
                variant="outline"
                nativeButton={false}
                render={
                  <Link
                    href={playwrightSetupReviewHref(project.id, preview.exportFingerprint, preview.reviewFingerprint)}
                  />
                }
              >
                Recheck review
              </Button>
            </>
          ) : (
            <p role="alert">{preview.reason}</p>
          )}

          <h2 className="text-lg font-semibold">Exported tests</h2>
          <p>
            Engine {preview.manifest.engine} · Browser {preview.manifest.browser}
          </p>
          <ul className="list-disc pl-6">
            {preview.manifest.scenarios.map(scenario => (
              <li key={scenario.scenarioRevisionId}>
                <Link
                  className="app-focus text-info underline"
                  href={withProjectScope(
                    scenario.journeyId
                      ? '/quality-journeys/' + encodeURIComponent(scenario.journeyId)
                      : '/test-cases/modify/' + encodeURIComponent(scenario.testCaseId),
                    project.id,
                  )}
                >
                  {scenario.scenarioRevisionId}
                </Link>
                {' · '}
                {scenario.approvedStepIds.length} steps
              </li>
            ))}
          </ul>
          <h2 className="text-lg font-semibold">Workflow and configuration</h2>
          <p>
            <code>{playwrightWorkflowPath}</code> runs <code>npm test</code> from{' '}
            <code>{playwrightExportDirectory}/</code>.
          </p>
          <p>
            Runs on every push, once a day and when started in GitHub. Set the repository variable{' '}
            <code>{portableTargetVariable}</code> to the address of the site to test before the first run.
          </p>
          <p>
            Public variables{' '}
            {preview.manifest.environmentVariables.map(name => (
              <code key={name}>{name}</code>
            ))}
            .
          </p>
          <p>
            Required secrets {preview.manifest.secretNames.length ? preview.manifest.secretNames.join(', ') : 'none'}.
          </p>
          <details>
            <summary className="app-focus cursor-pointer font-medium">Proposed files</summary>
            <ul className="list-disc break-all pl-6">
              {preview.proposedPaths.map(path => (
                <li key={path}>
                  <code>{path}</code>
                </li>
              ))}
            </ul>
          </details>
          {approval ? (
            <ConfirmDraft repository={approval.repository} action={submitDraft} localCli={approval.useLocalCli} />
          ) : ready ? (
            <div className="space-y-1">
              <p role="status">
                {useLocalCli
                  ? ready.workflows.length
                    ? 'GitHub CLI setup is limited to repositories without existing workflow files. You can still download the Playwright project.'
                    : 'GitHub CLI setup PR creation is unavailable for this review. Check the saved branch, account, and workflow access. You can still download the Playwright project.'
                  : 'Draft pull request creation is unavailable for this checkout.'}
              </p>
              <Link
                className="app-focus text-sm text-info underline"
                href={withProjectScope('/collaboration/github', project.id)}
              >
                Review GitHub setup
              </Link>
            </div>
          ) : null}
          <Button
            nativeButton={false}
            render={
              <a
                href={withProjectScope(
                  '/api/authoring/playwright-export?review=' + preview.exportFingerprint,
                  project.id,
                )}
              />
            }
          >
            Download Playwright project
          </Button>
        </>
      )}
    </section>
  )
}
