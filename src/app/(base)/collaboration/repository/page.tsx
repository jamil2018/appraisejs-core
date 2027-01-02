import { connection } from '@/services/automation-repository/store'
import { DestinationPanel } from './destination-panel'
import type { Metadata } from 'next'

import PageHeader from '@/components/typography/page-header'
import { requireActiveProject } from '@/lib/active-project'
import { inspectLocalCheckout } from '@/services/github-setup/github-setup'
import { readCollaborationBinding } from '@/services/repository-collaboration/query-service'
import type { ActiveProjectContext } from '@/services/target-project/target-project-service'

import { RepositoryControls } from '../collaboration-controls'
import { GithubConnection } from '../github/github-connection'

export const metadata: Metadata = { title: 'Repository' }

type Binding = Awaited<ReturnType<typeof readCollaborationBinding>>
type Checkout = Awaited<ReturnType<typeof inspectLocalCheckout>>

function CheckoutBranch({ checkout }: { checkout: Checkout }) {
  if (!checkout.ok) return null
  return (
    <div className="min-w-0">
      <dt className="text-muted-foreground">Checked-out branch</dt>
      <dd className="[overflow-wrap:anywhere]">
        {checkout.branch ?? (checkout.head ? 'Detached HEAD' : 'Unavailable')}
      </dd>
    </div>
  )
}

function CheckoutSummary({
  project,
  status,
  checkout,
}: {
  project: ActiveProjectContext
  status: Binding
  checkout: Checkout
}) {
  return (
    <details className="app-surface min-w-0 space-y-3 rounded-xl p-4">
      <summary className="app-focus cursor-pointer text-sm font-medium">Checkout details</summary>
      <dl className="grid gap-3 text-sm sm:grid-cols-2">
        <div className="min-w-0">
          <dt className="text-muted-foreground">Local checkout</dt>
          <dd className="[overflow-wrap:anywhere]">{project.canonicalPath ?? 'No local checkout is registered.'}</dd>
        </div>
        <CheckoutBranch checkout={checkout} />
        <div className="min-w-0">
          <dt className="text-muted-foreground">Tracked branch</dt>
          <dd className="[overflow-wrap:anywhere]">
            {status ? status.remoteName + '/' + status.trackedBranch : 'No branch is tracked for collaboration.'}
          </dd>
        </div>
      </dl>
    </details>
  )
}

function savedOriginBranch(project: ActiveProjectContext, status: Binding) {
  if (status?.repositoryRoot === project.canonicalPath && status.remoteName === 'origin') return status.trackedBranch
  return null
}

function githubTargetBranch(project: ActiveProjectContext, status: Binding, checkout: Checkout) {
  return savedOriginBranch(project, status) ?? (checkout.ok ? checkout.tracked : null)
}

function suggestedBranch(checkout: Extract<Checkout, { ok: true }>) {
  return checkout.tracked ?? checkout.branch ?? ''
}

function agentDefaults(checkout: Checkout) {
  if (!checkout.ok) return undefined
  return { branch: suggestedBranch(checkout), remote: checkout.originPresent ? 'origin' : '' }
}

function agentFormKey(project: ActiveProjectContext, checkout: Checkout) {
  return JSON.stringify(checkout.ok ? [project.id, checkout.stamp, checkout.tracked] : [project.id])
}

function collaborationInitiallyOpen(status: Binding, checkout: Checkout) {
  if (status) return true
  return !checkout.ok || !checkout.repository
}

function RepositorySetup({
  project,
  status,
  checkout,
}: {
  project: ActiveProjectContext
  status: Binding
  checkout: Checkout
}) {
  return (
    <>
      <GithubConnection
        project={project}
        checkout={checkout}
        trackedBranch={githubTargetBranch(project, status, checkout) ?? undefined}
      />
      <CheckoutSummary project={project} status={status} checkout={checkout} />
      <details
        className="app-surface min-w-0 space-y-3 rounded-xl p-4"
        open={collaborationInitiallyOpen(status, checkout)}
      >
        <summary className="app-focus cursor-pointer text-sm font-medium">Collaboration agent</summary>
        <RepositoryControls
          key={agentFormKey(project, checkout)}
          projectId={project.id}
          status={status}
          defaults={agentDefaults(checkout)}
        />
      </details>
    </>
  )
}

export default async function RepositoryPage({
  searchParams,
}: {
  searchParams: Promise<{ project?: string; github?: string }>
}) {
  const query = await searchParams
  const project = await requireActiveProject(typeof query.project === 'string' ? query.project : undefined)
  const [status, checkout, saved] = await Promise.all([
    readCollaborationBinding(project.id),
    project.kind === 'LOCAL_WORKSPACE' && project.canonicalPath
      ? inspectLocalCheckout(project.canonicalPath)
      : { ok: false as const, message: 'Select a project with a local checkout, then recheck.' },
    connection(project),
  ])

  return (
    <div className="min-w-0 max-w-3xl space-y-4">
      <PageHeader>Repository</PageHeader>
      <DestinationPanel
        key={project.id + saved.revision + (query.github ?? '')}
        projectId={project.id}
        projectName={project.displayName}
        connection={saved}
        githubResult={query.github}
      />
      {project.kind === 'LOCAL_WORKSPACE' && project.canonicalPath && (
        <details className="space-y-4" open={Boolean(status?.remoteAuthRepairRequired)}>
          <summary className="app-focus cursor-pointer rounded text-sm text-muted-foreground">
            Source checkout and team sync
          </summary>
          <p className="text-sm text-muted-foreground">
            These settings apply to your application checkout and shared editing. They are independent of the automation
            repository.
          </p>
          <RepositorySetup project={project} status={status} checkout={checkout} />
        </details>
      )}
    </div>
  )
}
