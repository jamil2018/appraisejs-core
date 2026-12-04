import prisma from '@/config/db-config'
import { collaborationHash } from '@/lib/repository-collaboration/canonical'
import { LandReviewBlocked, proposeLandReview, verifyLandCheckout } from '@/lib/repository-collaboration/land-review'
import type { ActiveProjectContext } from '@/services/target-project/target-project-service'

import { observeLandPull } from './branch-changes'
import { requestedLabel, reviewLabelResponse, syntheticLandAgent, type LandSelection } from './land-agent-contract'
import type { LandProjection, StoredLandRevision } from './land-agent-store'
import {
  landProposalJobsPath,
  openLandProposalJobs,
  type LandJob,
  type LandJobKey,
  type LandJobState,
} from './land-proposal-jobs'

const LAND_REHEARSAL_RELEASED: boolean = false
export function landRehearsalEnabled() {
  return LAND_REHEARSAL_RELEASED && process.env.APPRAISE_LAND_FIXTURE_REVIEW === '1'
}

type JobView = { attempt: string; state: LandJobState }
export type LandCard =
  | { state: 'held' }
  | { state: 'blocked'; message: string }
  | { state: 'review'; scope: string; providerReady: boolean; history: StoredLandRevision[]; active: JobView | null }
export type LandAgentResult =
  | { status: 'ok'; card: Extract<LandCard, { state: 'review' }> }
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
  return { scope, proposal: { ...reviewed, evidence: { pull, head, base, mergeBase } } }
}

const provider = () => syntheticLandAgent(process.env.APPRAISE_LAND_SYNTHETIC_AGENT)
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
  const { history, active } = await withJobs(jobs => jobs.view({ project: projectKey(project), scope }))
  return {
    state: 'review',
    scope,
    providerReady: Boolean(provider()),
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
  message: 'The provider response could not be verified. Retry this request.',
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
  if (!provider()) return { status: 'retry', message: 'The synthetic proposal provider is unavailable.' }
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

export async function advanceLandJob(
  project: ActiveProjectContext,
  scope: string,
  id: string,
): Promise<LandAgentResult> {
  if (!landRehearsalEnabled()) return stale
  const key = keyFor(project, scope, id)
  const agent = provider()
  if (!agent) return describeJob(project, await withJobs(jobs => jobs.read(key)))
  const claim = await withJobs(jobs => jobs.claim(key))
  if (!claim.claimed) return describeJob(project, claim.job)
  const job = claim.job
  const finish = async (
    result: { state: 'stale' | 'retry' | 'clarify' } | { state: 'ready'; proposal: LandProjection },
  ) => describeJob(project, await withJobs(jobs => jobs.finish(key, job.fence, result)))
  try {
    const baseline = await assess(project)
    if (baseline.scope !== scope) return await finish({ state: 'stale' })
    const { history } = await withJobs(jobs => jobs.view(key))
    const latest = history.at(-1)?.proposal
    if ((latest?.revision ?? null) !== job.previous || (latest === undefined) !== (job.feedback === null))
      return await finish({ state: 'stale' })
    const choice = job.feedback === null ? 'base' : requestedLabel(job.feedback)
    if (!choice || choice === latest?.selected) return await finish({ state: 'clarify' })
    // Record the one-time dispatch before entering the provider. A later cancel still fences persistence.
    if (!(await withJobs(jobs => jobs.beginDispatch(key, job.fence)))) return await finish({ state: 'retry' })
    const selected = await reviewLabelResponse(
      {
        protocol: 'land-label-review/v1',
        scope,
        previous: job.previous,
        attempt: id,
        recordKind: baseline.proposal.kind,
        feedback: job.feedback,
        allowedChoice: choice,
      },
      agent,
      AbortSignal.timeout(Math.max(1, job.deadline - Date.now())),
    )
    if (!selected) return await finish({ state: 'retry' })
    const verified = await assess(project, selected)
    if (verified.scope !== scope || verified.proposal.validation.intent !== baseline.proposal.validation.intent)
      return await finish({ state: 'stale' })
    const { proposal: candidate } = verified
    const revision = collaborationHash({ scope, prior: job.previous, core: candidate.revision, feedback: job.feedback })
    return await finish({ state: 'ready', proposal: { ...candidate, revision, previous: job.previous } })
  } catch (error) {
    return finish({ state: error instanceof LandReviewBlocked ? 'stale' : 'retry' })
  }
}
