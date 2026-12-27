import prisma from '@/config/db-config'
import { collaborationHash } from '@/lib/repository-collaboration/canonical'
import {
  LandReviewBlocked,
  prepareLandResolution,
  proposeLandReview,
  verifyLandCheckout,
} from '@/lib/repository-collaboration/land-review'
import { createLocalLandResolution } from '@/lib/repository-collaboration/land-resolution-git'
import type { ActiveProjectContext } from '@/services/target-project/target-project-service'

import { observeLandPull } from './branch-changes'
import { requestedLabel, type LandSelection } from './land-agent-contract'
import type { LandProjection, StoredLandRevision } from './land-agent-store'
import {
  landProposalJobsPath,
  openLandProposalJobs,
  type LandJob,
  type LandJobKey,
  type LandJobState,
} from './land-proposal-jobs'

export function landRehearsalEnabled() {
  return process.env.APPRAISE_GITHUB_CLI_ENABLED === '1'
}

type JobView = { attempt: string; state: LandJobState }
export type LandCard =
  | { state: 'held' }
  | { state: 'blocked'; message: string }
  | {
      state: 'review'
      scope: string
      kind: 'test-case' | 'locator'
      baseLabel: string
      featureLabel: string
      canResolve: boolean
      history: StoredLandRevision[]
      active: JobView | null
    }
export type LandAgentResult =
  | { status: 'ok'; card: Extract<LandCard, { state: 'review' }> }
  | { status: 'resolved'; branch: string; commit: string; created: boolean }
  | { status: 'queued' | 'preparing' | 'retry' | 'stale' | 'clarify' | 'cancelled' | 'expired'; message: string }

async function assess(project: ActiveProjectContext, selection: LandSelection = 'base') {
  if (project.kind !== 'LOCAL_WORKSPACE' || !project.canonicalPath)
    throw new LandReviewBlocked('Select the registered feature checkout to review this pull request.')
  const path = project.canonicalPath
  async function current() {
    const binding = await prisma.collaborationBinding.findUnique({
      where: { targetProjectId: project.id },
      include: { targetProject: { select: { kind: true, canonicalPath: true, canonicalIdentity: true } } },
    })
    if (
      !binding?.enabled ||
      !binding.portableProjectId ||
      binding.repositoryRoot !== path ||
      binding.remoteName !== 'origin' ||
      binding.targetProject.kind !== project.kind ||
      binding.targetProject.canonicalPath !== path ||
      binding.targetProject.canonicalIdentity !== project.canonicalIdentity
    )
      throw new LandReviewBlocked('The checkout has no verified AppraiseJS collaboration ownership.')
    const pull = await observeLandPull(project, verifyLandCheckout)
    if (!pull || pull.baseRef !== binding.trackedBranch)
      throw new LandReviewBlocked('The exact open pull request, feature tip, and project base could not be verified.')
    return {
      ...pull,
      projectId: project.id,
      checkoutIdentity: project.canonicalIdentity,
      bindingId: binding.id,
      portableProjectId: binding.portableProjectId,
    }
  }
  const identity = await current()
  const reviewed = await proposeLandReview(path, identity, undefined, selection)
  if (collaborationHash(identity) !== collaborationHash(await current()))
    throw new LandReviewBlocked('The pull request changed during review. Open the latest state.')
  const { pull, head, base, mergeBase } = reviewed.evidence
  const scope = collaborationHash({ evidence: reviewed.evidence, intent: reviewed.validation.intent })
  return { scope, identity, path, proposal: { ...reviewed, evidence: { pull, head, base, mergeBase } } }
}

const projectKey = (project: ActiveProjectContext) => collaborationHash([project.id, project.canonicalIdentity])
type Jobs = ReturnType<typeof openLandProposalJobs>
async function withJobs<T>(operation: (jobs: Jobs) => T): Promise<T> {
  const jobs = openLandProposalJobs(await landProposalJobsPath())
  try {
    return operation(jobs)
  } finally {
    jobs.close()
  }
}
async function readCard(project: ActiveProjectContext, scope: string): Promise<Extract<LandCard, { state: 'review' }>> {
  const current = await assess(project)
  if (current.scope !== scope) throw new LandReviewBlocked('The reviewed conflict changed.')
  const { history, active } = await withJobs(jobs => jobs.view({ project: projectKey(project), scope }))
  return {
    state: 'review',
    scope,
    kind: current.proposal.kind,
    baseLabel: current.proposal.baseLabel,
    featureLabel: current.proposal.featureLabel,
    canResolve: process.env.APPRAISE_GITHUB_BRANCH_WRITE_ENABLED === '1',
    history,
    active: active ? { attempt: active.attempt, state: active.state } : null,
  }
}
export async function reviewLandRehearsal(project: ActiveProjectContext): Promise<LandCard> {
  if (!landRehearsalEnabled()) return { state: 'held' }
  try {
    const { scope } = await assess(project)
    return await readCard(project, scope)
  } catch (error) {
    return {
      state: 'blocked',
      message:
        error instanceof LandReviewBlocked
          ? error.message
          : 'The pull request, checkout, or validation evidence could not be verified.',
    }
  }
}

const stale: LandAgentResult = {
  status: 'stale',
  message: 'The review changed or another request is active. Reopen Changes for the current proposal.',
}
const retry: LandAgentResult = {
  status: 'retry',
  message: 'The local label choice could not be verified. Retry this request.',
}
const jobMessages = {
  queued: 'Proposal queued.',
  preparing: 'Preparing proposal. If the worker was interrupted, cancel this request or wait for its deadline.',
  cancelled: 'Request cancelled. The review history is unchanged.',
  expired: 'The proposal deadline passed without a verified result. Start a new request to try again.',
  stale: stale.message,
  retry: retry.message,
  clarify:
    'Which label should this review use, the base branch’s or the feature branch’s? Changes to expected behavior need a separate review.',
}
async function describeJob(project: ActiveProjectContext, job: LandJob | null): Promise<LandAgentResult> {
  if (!job) return stale
  if (job.state !== 'ready') return { status: job.state, message: jobMessages[job.state] }
  // A recovered receipt belongs to the current observed review or stays historical.
  try {
    if ((await assess(project)).scope !== job.scope) return stale
    return { status: 'ok', card: await readCard(project, job.scope) }
  } catch {
    return stale
  }
}
const keyFor = (project: ActiveProjectContext, scope: string, attempt: string): LandJobKey => ({
  project: projectKey(project),
  scope,
  attempt,
})

export async function requestLandAgent(
  project: ActiveProjectContext,
  input: { scope: string; previous: string | null; attempt: string; feedback: string | null },
): Promise<LandAgentResult> {
  if (!landRehearsalEnabled()) return stale
  const job = await withJobs(jobs =>
    jobs.enqueue({
      ...keyFor(project, input.scope, input.attempt),
      previous: input.previous,
      feedback: input.feedback,
    }),
  )
  return describeJob(project, job)
}

export async function landJobStatus(project: ActiveProjectContext, scope: string, attempt: string) {
  if (!landRehearsalEnabled()) return stale
  return describeJob(project, await withJobs(jobs => jobs.read(keyFor(project, scope, attempt))))
}

export async function cancelLandAttempt(project: ActiveProjectContext, scope: string, attempt: string) {
  if (!landRehearsalEnabled()) return stale
  return describeJob(project, await withJobs(jobs => jobs.cancel(keyFor(project, scope, attempt))))
}

function matchesReceipt(
  entry: StoredLandRevision,
  prepared: Awaited<ReturnType<typeof prepareLandResolution>>,
  scope: string,
) {
  const latest = entry.proposal
  const proposal = prepared.proposal
  const digest = collaborationHash({ scope, prior: latest.previous, core: proposal.revision, feedback: entry.feedback })
  return [
    latest.revision === digest,
    latest.kind === proposal.kind,
    latest.label === proposal.label,
    latest.baseLabel === proposal.baseLabel,
    latest.featureLabel === proposal.featureLabel,
  ].every(Boolean)
}

async function verifyResolutionCurrent(project: ActiveProjectContext, scope: string, latest: LandProjection) {
  const refreshed = await assess(project, latest.selected)
  if ([refreshed.scope !== scope, refreshed.proposal.validation.snapshot !== latest.validation.snapshot].some(Boolean))
    throw new LandReviewBlocked('The pull request changed during resolution.')
  const visible = await withJobs(jobs => jobs.view({ project: projectKey(project), scope }))
  if ([Boolean(visible.active), visible.history.at(-1)?.proposal.revision !== latest.revision].some(Boolean))
    throw new LandReviewBlocked('The reviewed choice changed during resolution.')
}

async function createReviewedResolution(project: ActiveProjectContext, scope: string, revision: string) {
  const current = await assess(project)
  if (current.scope !== scope) throw new LandReviewBlocked('The reviewed conflict changed.')
  const { history, active } = await withJobs(jobs => jobs.view({ project: projectKey(project), scope }))
  const entry = history.at(-1)
  if (!entry) throw new LandReviewBlocked('The reviewed choice changed.')
  if ([entry.proposal.revision !== revision, Boolean(active)].some(Boolean))
    throw new LandReviewBlocked('The reviewed choice changed.')
  const latest = entry.proposal
  const prepared = await prepareLandResolution(current.path, current.identity, latest.selected, latest)
  await verifyPreparedResolution(project, scope, entry, prepared)
  return createLocalLandResolution(current.path, scope, latest.revision, prepared.proposal, prepared.files, () =>
    verifyResolutionCurrent(project, scope, latest),
  )
}

async function verifyPreparedResolution(
  project: ActiveProjectContext,
  scope: string,
  entry: StoredLandRevision,
  prepared: Awaited<ReturnType<typeof prepareLandResolution>>,
) {
  if (!matchesReceipt(entry, prepared, scope)) throw new LandReviewBlocked('The review receipt changed.')
  await verifyResolutionCurrent(project, scope, entry.proposal)
}

function resolutionFailure(error: unknown): LandAgentResult {
  return error instanceof LandReviewBlocked
    ? stale
    : { status: 'retry', message: 'The local resolution could not be verified. Reopen Changes and try again.' }
}

export async function resolveLandProposal(
  project: ActiveProjectContext,
  scope: string,
  revision: string,
): Promise<LandAgentResult> {
  if (!landRehearsalEnabled()) return stale
  if (process.env.APPRAISE_GITHUB_BRANCH_WRITE_ENABLED !== '1')
    return { status: 'retry', message: 'The host must enable GitHub branch writes before creating a local resolution.' }
  try {
    return { status: 'resolved', ...(await createReviewedResolution(project, scope, revision)) }
  } catch (error) {
    return resolutionFailure(error)
  }
}

type ClaimedLandJob = LandJob & { fence: string }
type JobOutcome = { state: 'stale' | 'retry' | 'clarify' } | { state: 'ready'; proposal: LandProjection }

function validPredecessor(latest: LandProjection | undefined, job: LandJob) {
  return [(latest?.revision ?? null) === job.previous, (latest === undefined) === (job.feedback === null)].every(
    Boolean,
  )
}

function nextChoice(latest: LandProjection | undefined, feedback: string | null) {
  const choice = feedback === null ? 'base' : requestedLabel(feedback)
  return choice === latest?.selected ? undefined : choice
}

async function candidateForChoice(
  project: ActiveProjectContext,
  scope: string,
  job: ClaimedLandJob,
  key: LandJobKey,
  choice: LandSelection,
  intent: string,
): Promise<JobOutcome> {
  if (!(await withJobs(jobs => jobs.beginDispatch(key, job.fence)))) return { state: 'retry' }
  const verified = await assess(project, choice)
  if ([verified.scope !== scope, verified.proposal.validation.intent !== intent].some(Boolean))
    return { state: 'stale' }
  const candidate = verified.proposal
  const revision = collaborationHash({ scope, prior: job.previous, core: candidate.revision, feedback: job.feedback })
  return { state: 'ready', proposal: { ...candidate, revision, previous: job.previous } }
}

async function proposeJobChoice(
  project: ActiveProjectContext,
  scope: string,
  job: ClaimedLandJob,
  key: LandJobKey,
): Promise<JobOutcome> {
  const baseline = await assess(project)
  const { history } = await withJobs(jobs => jobs.view(key))
  const latest = history.at(-1)?.proposal
  if ([baseline.scope !== scope, !validPredecessor(latest, job)].some(Boolean)) return { state: 'stale' }
  const choice = nextChoice(latest, job.feedback)
  if (!choice) return { state: 'clarify' }
  return candidateForChoice(project, scope, job, key, choice, baseline.proposal.validation.intent)
}

function failedJob(error: unknown): JobOutcome {
  return { state: error instanceof LandReviewBlocked ? 'stale' : 'retry' }
}

export async function advanceLandJob(
  project: ActiveProjectContext,
  scope: string,
  id: string,
): Promise<LandAgentResult> {
  if (!landRehearsalEnabled()) return stale
  const key = keyFor(project, scope, id)
  const claim = await withJobs(jobs => jobs.claim(key))
  if (!claim.claimed) return describeJob(project, claim.job)
  const job = claim.job
  const finish = async (outcome: JobOutcome) =>
    describeJob(project, await withJobs(jobs => jobs.finish(key, job.fence, outcome)))
  try {
    return await finish(await proposeJobChoice(project, scope, job, key))
  } catch (error) {
    return finish(failedJob(error))
  }
}
