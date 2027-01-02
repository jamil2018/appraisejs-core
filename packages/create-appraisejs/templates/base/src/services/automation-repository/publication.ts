import { z } from 'zod'
import { reviewableText } from '@/lib/repository-collaboration/review-text'
import { checkKey } from '@/lib/quality-journey/repository-test-data'
import prisma from '@/config/db-config'
import { previewPlaywrightProjectInTransaction } from '@/services/coordinator/playwright-project-export'
import { ServiceError } from '@/services/shared/errors'
import type { ActiveProjectContext } from '@/services/target-project/target-project-service'
import { describePublication, comparisonFiles } from './review'
import { portableDefinitions } from './definitions'
import { githubReviewBlob, inspectGithub, publishGithub } from './github'
import { localReviewBlob, inspectLocal, publishLocal } from './local'
import { gitBlob, digest, packageFiles, planPublication, validateDirectory } from './layout'
import { changeConnection, currentState, checkReceiptCapacity } from './store'
import type { Destination, PublicationReview, RepositorySnapshot } from './types'

async function inspect(target: Destination) {
  validateDirectory(target.directory)
  const snapshot =
    target.kind === 'local'
      ? await inspectLocal(target.repository)
      : await inspectGithub(target.repository, target.branch)
  if (snapshot.branch !== target.branch || ('root' in snapshot && snapshot.root !== target.repository))
    throw new ServiceError('The checkout or branch changed. Switch back or reconnect the repository.', 'CONFLICT')
  return snapshot
}

export async function discover(kind: Destination['kind'], repository: string, branch: string) {
  const snap = kind === 'local' ? await inspectLocal(repository) : await inspectGithub(repository, branch)
  return {
    kind,
    repository: 'root' in snap ? String(snap.root) : repository,
    branch: snap.branch,
    directory: Object.keys(snap.entries).length ? 'automation' : '',
  }
}

export async function connect(project: ActiveProjectContext, revision: string, target: Destination | null) {
  return changeConnection(project, revision, async state => {
    if (target) {
      if (state.destination) throw new ServiceError('Disconnect the current destination first.', 'CONFLICT')
      const snapshot = await inspect(target)
      const prefix = target.directory ? target.directory + '/' : ''
      const manifest = prefix + 'appraise/definitions/manifest.json'
      const previous = state.receipts[digest(target)]?.files ?? {}
      if (Object.hasOwn(snapshot.entries, manifest) && !previous[manifest])
        throw new ServiceError(
          'This directory already has a definition snapshot. Choose a separate directory.',
          'CONFLICT',
        )
      planPublication(target, snapshot, new Map([[manifest, '']]), previous, false, false)
    }
    state.destination = target
    state.workflow = false
  })
}

export async function setWorkflow(project: ActiveProjectContext, revision: string, workflow: boolean) {
  return changeConnection(project, revision, async state => {
    if (!state.destination) throw new ServiceError('Connect a repository first.', 'CONFLICT')
    state.workflow = workflow
  })
}

type Receipt = Awaited<ReturnType<typeof currentState>>['receipts'][string]

// Older receipts stored a single path. Only retain it for the exact checks
// that actually used it in the last AppraiseJS publication.
async function publishedChecks(target: Destination, receipt?: Receipt) {
  if (!receipt?.reference) return receipt?.liveChecks
  const sha = receipt.files[(target.directory ? target.directory + '/' : '') + 'appraise-project.json']
  const read = target.kind === 'github' ? githubReviewBlob : localReviewBlob
  const text = sha && (await read(target.repository, sha))
  const invalid = new ServiceError(
    'Could not verify the last published live checks. Restore access to the previous project manifest and retry.',
    'CONFLICT',
  )
  if (!text || !reviewableText(text, 1_000_000) || gitBlob(text) !== sha) throw invalid
  const manifest = z.object({
    scenarios: z.array(
      z.object({
        scenarioRevisionId: z.string(),
        testCaseId: z.string(),
        runtimeCollection: z.object({ reference: z.string() }).optional(),
      }),
    ),
  })
  const parsed = manifest.safeParse(JSON.parse(text))
  if (!parsed.success) throw invalid
  const checks: Record<string, string> = {}
  for (const item of parsed.data.scenarios) {
    if (item.runtimeCollection?.reference === receipt.reference)
      checks[checkKey(item.scenarioRevisionId, item.testCaseId)] = receipt.reference
  }
  if (!Object.keys(checks).length) throw invalid
  return checks
}

async function generate(projectId: string, liveChecks?: Record<string, string>) {
  return prisma.$transaction(
    async tx => {
      const definitions = await portableDefinitions(projectId, tx)
      const tests = await previewPlaywrightProjectInTransaction(projectId, tx, 'repository', liveChecks)
      return { definitions, tests }
    },
    { timeout: 20000 },
  )
}

async function prepare(project: ActiveProjectContext, state: Awaited<ReturnType<typeof currentState>>) {
  const target = state.destination
  if (!target) throw new ServiceError('Connect a repository first.', 'CONFLICT')
  const snapshot: RepositorySnapshot = await inspect(target)
  const workflow = state.workflow ?? false
  const liveChecks = await publishedChecks(target, state.receipts[digest(target)])
  const { definitions, tests } = await generate(project.id, liveChecks)
  const files = packageFiles(target.directory, definitions, tests.files, workflow)
  const previous = state.receipts[digest(target)]?.files ?? {}
  const { changes, baseline } = planPublication(target, snapshot, files, previous, true, workflow)
  if (changes.length > 1000)
    throw new ServiceError('This review exceeds the limit of 1,000 changed files. Publish smaller updates.', 'CONFLICT')
  checkReceiptCapacity(state, digest(target), baseline, liveChecks)
  const review = {
    head: snapshot.head,
    changes,
    definitions: definitions.size - 1,
    scenarios: tests.scenarios.map(({ title, changesData, runtimeCollection }) => ({
      title,
      changesData,
      runtimeCollection,
    })),
    omitted: tests.leftOut.map(item => ({ title: item.title ?? item.scenarioId, reason: item.reason })),
  }
  const fingerprint = digest([project.id, state.revision, target, workflow, review])
  return { target, files, snapshot, baseline, liveChecks, review: { ...review, fingerprint } }
}

export async function reviewPublication(project: ActiveProjectContext, revision: string): Promise<PublicationReview> {
  const { target, files, snapshot, review } = await prepare(project, await currentState(project, revision))
  const read = target.kind === 'github' ? githubReviewBlob : localReviewBlob
  const compared = await comparisonFiles(review.changes, snapshot.entries, sha => read(target.repository, sha))
  const items = describePublication(project.id, target.directory, compared, files)
  const { changes, ...summary } = review
  return { ...summary, changeCount: changes.length, files: compared, items }
}

export async function commitPublication(
  project: ActiveProjectContext,
  revision: string,
  fingerprint: string,
  message: string,
) {
  return changeConnection(project, revision, async state => {
    const { target, baseline, liveChecks, review } = await prepare(project, state)
    if (!review.changes.length || review.fingerprint !== fingerprint)
      throw new ServiceError('The tests or repository changed. Review the latest files before committing.', 'CONFLICT')
    const publish = target.kind === 'local' ? publishLocal : publishGithub
    const files = new Map(review.changes.map(item => [item.path, item.content]))
    const commit = await publish(target.repository, target.branch, review.head, files, message)
    const key = digest(target)
    state.receipts[key] = {
      commit,
      files: baseline,
      liveChecks,
    }
  })
}
