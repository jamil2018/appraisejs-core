import { createHash, randomUUID } from 'node:crypto'
import type { Prisma, PrismaClient } from '@prisma/client'

import prisma from '@/config/db-config'
import type { SavedTestRunRequest } from '@/lib/conversation/saved-test-request'
import type { ConversationRecord } from '@/lib/conversation/workspace-records'
import { runnerFailure } from '@/lib/test-failure/sort-failure'
import { readSortedFailures } from '@/services/report/sorted-failures'
import { ServiceError } from '@/services/shared/errors'
import { readTestRunProgress } from '@/services/test-run/run-progress-service'
import { RuntimeCapsuleTestRunService } from '@/services/test-run/runtime-capsule-test-run-service'
import { createIndependentAuthoredCapsuleTestRun, isTestRunNameTaken } from '@/services/test-run/test-run-service'
import {
  builtInStepDefinitions,
  computeStepReferenceHash,
  stepInvocationSchema,
} from '../../../packages/cucumber-runtime/src/step-definitions/index.ts'

type Answer = { content: string; records: ConversationRecord[] }
type Offer = Pick<ConversationRecord, 'kind' | 'id' | 'destination' | 'savedRun'>
type MessageScope = { targetProjectId: string; conversationId: string; messageId: string }

/** Steps that only open, wait for or read a page. Any other step, or a changed one, may change data. */
const readingGroups = new Set([
  'assertions',
  'navigation',
  'wait',
  'waits',
  'synchronization',
  'store',
  'viewport',
  'random.data',
  'data.diagnostics',
])
const readingSteps = new Set(
  builtInStepDefinitions
    .filter(({ intent }) =>
      intent.capabilities.every(
        item => readingGroups.has(item) || item.endsWith('.assertion') || item.endsWith('-observation'),
      ),
    )
    .map(
      definition => `${definition.identity.id}@${definition.identity.version}#${computeStepReferenceHash(definition)}`,
    ),
)

function onlyReads(invocationJson: string) {
  try {
    const { step } = stepInvocationSchema.parse(JSON.parse(invocationJson))
    return readingSteps.has(`${step.id}@${step.version}#${step.definitionHash}`)
  } catch {
    return false
  }
}

const activeSuite = (targetProjectId: string) => ({
  targetProjectId,
  archivedAt: null,
  module: { targetProjectId, archivedAt: null },
})

/** Read the tests an offer covers as they are saved now. The hash changes with anything the person would review. */
export async function reviewSavedTests(
  targetProjectId: string,
  { kind, id, destination, savedRun }: Offer,
  client: PrismaClient = prisma,
) {
  if (!savedRun) return null
  const environment = await client.environment.findFirst({
    where: { id: savedRun.environmentId, targetProjectId, archivedAt: null },
    select: { id: true, name: true, baseUrl: true },
  })
  const suiteId = kind === 'TEST_SUITE' ? id : undefined
  const suite = suiteId
    ? await client.testSuite.findFirst({
        where: { ...activeSuite(targetProjectId), id: suiteId },
        select: { name: true },
      })
    : undefined
  if (!environment || (suiteId && !suite)) return null
  const rows = await client.testCase.findMany({
    where: {
      targetProjectId,
      archivedAt: null,
      ...(suiteId ? { TestSuite: { some: { id: suiteId } } } : destination ? {} : { id }),
    },
    orderBy: [{ title: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      title: true,
      steps: { orderBy: { order: 'asc' }, select: { invocationJson: true } },
      TestSuite: {
        where: { ...activeSuite(targetProjectId), ...(suiteId && { id: suiteId }) },
        orderBy: { id: 'asc' },
        select: { id: true },
        take: 1,
      },
    },
  })
  const tests = rows.flatMap(({ id, title, steps, TestSuite: [owner] }) =>
    owner && steps.length
      ? [{ id, title, suiteId: owner.id, mayChangeData: !steps.every(step => onlyReads(step.invocationJson)) }]
      : [],
  )
  const hash = createHash('sha256')
    .update(JSON.stringify([environment, tests, rows.map(row => row.steps)]))
    .digest('hex')
  const name = suite?.name ?? (destination ? 'All saved tests' : (rows[0]?.title ?? ''))
  // A test without steps or without a suite has nothing to run. The card says how many were left out.
  return { name, environment, tests, leftOut: rows.length - tests.length, hash }
}

async function findNamed(targetProjectId: string, { scope, name }: SavedTestRunRequest): Promise<ConversationRecord[]> {
  const read = async (match: { equals: string } | { contains: string }) => {
    const byId = 'equals' in match ? [{ id: name }] : []
    const options = { orderBy: [{ updatedAt: 'desc' as const }, { id: 'asc' as const }], take: 8 }
    const suites =
      scope === 'test'
        ? []
        : await prisma.testSuite.findMany({
            ...options,
            where: { ...activeSuite(targetProjectId), OR: [{ name: match }, ...byId] },
            select: { id: true, name: true },
          })
    if (suites.length) return suites.map(row => ({ kind: 'TEST_SUITE' as const, id: row.id, title: row.name }))
    if (scope === 'suite') return []
    const cases = await prisma.testCase.findMany({
      ...options,
      where: { targetProjectId, archivedAt: null, OR: [{ title: match }, ...byId] },
      select: { id: true, title: true },
    })
    return cases.map(row => ({ kind: 'TEST_CASE' as const, id: row.id, title: row.title }))
  }
  const partial = await read({ contains: name })
  // SQLite compares “contains” without case, unlike “equals”.
  const same = partial.filter(row => row.title.trim().toLowerCase() === name.toLowerCase())
  if (same.length) return same
  const exact = await read({ equals: name })
  return exact.length ? exact : partial
}

async function chooseEnvironment(targetProjectId: string, name: string | undefined) {
  const environments = await prisma.environment.findMany({
    where: { targetProjectId, archivedAt: null },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
    select: { id: true, name: true },
  })
  const matches = name ? environments.filter(row => row.name.toLowerCase() === name.toLowerCase()) : environments
  return { environments, environment: matches.length === 1 ? matches[0] : undefined }
}

/** Describe one selection and attach the card that runs it. */
export async function offerSavedTests(
  targetProjectId: string,
  target: ConversationRecord,
  environment: { id: string; name: string },
  client: PrismaClient = prisma,
): Promise<Answer> {
  const record: ConversationRecord = { ...target, savedRun: { environmentId: environment.id } }
  const review = await reviewSavedTests(targetProjectId, record, client)
  if (!review?.tests.length)
    return {
      content:
        target.kind === 'TEST_SUITE'
          ? `“${target.title}” has no tests with steps yet. Add tests to the suite, then ask again.`
          : target.destination
            ? 'This project has no saved tests to run yet.'
            : `“${target.title}” can’t run yet. Give it steps and add it to a suite, then ask again.`,
      records: [{ ...target, savedRun: undefined }],
    }
  const count = review.tests.length === 1 ? '1 test' : `${review.tests.length} tests`
  return {
    content: `${target.destination ? 'All saved tests' : `“${target.title}”`} on ${environment.name}: ${count}.`,
    records: [record],
  }
}

function askForOneTarget({ scope, name }: SavedTestRunRequest, targetProjectId: string, matches: ConversationRecord[]) {
  if (matches.length)
    return {
      content: `More than one saved ${matches[0]!.kind === 'TEST_SUITE' ? 'suite' : 'test'} matches “${name}”. Ask again with one full name or ID in quotes.`,
      records: matches.map(row => ({ ...row, title: `${row.title.slice(0, 400)} (${row.id})` })),
    }
  const list = { id: targetProjectId, destination: 'list' as const }
  if (scope === 'suite')
    return {
      content: `I couldn’t find a saved suite named “${name}” in this project.`,
      records: [{ ...list, kind: 'TEST_SUITE' as const, title: 'Open Test suites' }],
    }
  return {
    content: `I couldn’t find a saved ${scope === 'test' ? 'test' : 'suite or test'} named “${name}” in this project.`,
    records: [{ ...list, kind: 'TEST_CASE' as const, title: 'Open Test scenarios' }],
  }
}

function askForEnvironment(
  targetProjectId: string,
  names: string[],
  { environmentName }: SavedTestRunRequest,
  target: ConversationRecord,
): Answer {
  if (!names.length)
    return {
      content:
        'This project has no environment to run tests on. Add one with the address of your site, then ask again.',
      records: [{ kind: 'ENVIRONMENT', id: targetProjectId, destination: 'create', title: 'Create environment' }],
    }
  const problem = environmentName
    ? `There isn’t one environment named “${environmentName}”.`
    : 'Which environment should I use?'
  const listed = names
    .slice(0, 8)
    .map(name => `“${name}”`)
    .join(', ')
  const example = `Run ${target.destination ? 'all tests' : `“${target.title}”`} on “${names[0]}”`
  return { content: `${problem} This project has ${listed}. For example, send: ${example}`, records: [] }
}

/** Find the named tests and offer to run them. Nothing starts here. */
export async function answerSavedTestRun(targetProjectId: string, request: SavedTestRunRequest): Promise<Answer> {
  const targets: ConversationRecord[] =
    request.scope === 'all'
      ? [{ kind: 'TEST_CASE', id: targetProjectId, destination: 'list', title: 'Open Test scenarios' }]
      : await findNamed(targetProjectId, request)
  const [target] = targets
  if (!target || targets.length > 1) return askForOneTarget(request, targetProjectId, targets)
  const { environments, environment } = await chooseEnvironment(targetProjectId, request.environmentName)
  if (environment) return offerSavedTests(targetProjectId, target, environment)
  return askForEnvironment(
    targetProjectId,
    environments.map(row => row.name),
    request,
    target,
  )
}

/** Offer the same tests again when the run was started from a saved-test reply in this chat. */
export async function answerSavedTestRerun(
  scope: { targetProjectId: string; conversationId?: string },
  testRunId: string,
): Promise<Answer | undefined> {
  if (!scope.conversationId) return undefined
  const message = await prisma.projectConversationMessage.findFirst({
    where: {
      conversationId: scope.conversationId,
      conversation: { targetProjectId: scope.targetProjectId },
      role: 'APPRAISE',
      recordsJson: { contains: `"testRunId":"${testRunId}"` },
    },
    select: { recordsJson: true },
  })
  const saved = readOffer(message?.recordsJson)
  if (!saved?.savedRun) return undefined
  const { savedRun, ...target } = saved
  const { environments } = await chooseEnvironment(scope.targetProjectId, undefined)
  const environment = environments.find(row => row.id === savedRun.environmentId)
  if (!environment) return { content: 'The environment for that run is no longer available.', records: [target] }
  return offerSavedTests(scope.targetProjectId, target, environment)
}

/** “Run it on Staging” after a saved-test reply, unless a newer suite was created in this chat. */
export async function answerSavedTestsElsewhere(
  scope: { targetProjectId: string; conversationId?: string },
  environmentName: string,
): Promise<Answer | undefined> {
  if (!scope.conversationId) return undefined
  const message = await prisma.projectConversationMessage.findFirst({
    where: {
      conversationId: scope.conversationId,
      conversation: { targetProjectId: scope.targetProjectId },
      role: 'APPRAISE',
      OR: [{ recordsJson: { contains: '"savedRun":' } }, { id: { startsWith: 'suite-created:' } }],
    },
    orderBy: { ordinal: 'desc' },
    select: { recordsJson: true },
  })
  const saved = readOffer(message?.recordsJson)
  if (!saved) return undefined
  const { environment } = await chooseEnvironment(scope.targetProjectId, environmentName)
  if (environment) return offerSavedTests(scope.targetProjectId, saved, environment)
  return { content: `There isn’t one environment named “${environmentName}” in this project.`, records: [] }
}

const readRecords = (recordsJson: string | null | undefined) => JSON.parse(recordsJson ?? '[]') as ConversationRecord[]

function readOffer(recordsJson: string | null | undefined) {
  return readRecords(recordsJson).find(record => record.savedRun)
}

/** Change what the offer says about its run. The other records on the reply stay. */
function withRun(recordsJson: string, savedRun: ConversationRecord['savedRun']) {
  return readRecords(recordsJson).map(record => (record.savedRun ? { ...record, savedRun } : record))
}

async function readMessageOffer({ targetProjectId, conversationId, messageId }: MessageScope) {
  const message = await prisma.projectConversationMessage.findFirst({
    where: { id: messageId, conversationId, role: 'APPRAISE', conversation: { targetProjectId } },
    select: { recordsJson: true },
  })
  const record = readOffer(message?.recordsJson)
  const review = record && (await reviewSavedTests(targetProjectId, record))
  if (!message?.recordsJson || !record?.savedRun || !review)
    throw new ServiceError('These tests are no longer available here. Ask to run them again.', 'CONFLICT', 409)
  return { recordsJson: message.recordsJson, record, savedRun: record.savedRun, review }
}
type MessageOffer = Awaited<ReturnType<typeof readMessageOffer>>

/** Save the run on the reply before it exists, so a second click or tab cannot start another. */
async function claim(scope: MessageScope, { recordsJson, savedRun }: MessageOffer, name: string) {
  const testRunId = randomUUID()
  const claimed = JSON.stringify([
    ...withRun(recordsJson, { environmentId: savedRun.environmentId, testRunId }),
    { kind: 'TEST_RUN', id: testRunId, title: name.slice(0, 512) },
  ] satisfies ConversationRecord[])
  const { count } = await prisma.projectConversationMessage.updateMany({
    where: { id: scope.messageId, conversationId: scope.conversationId, recordsJson },
    data: { recordsJson: claimed },
  })
  return count === 1 ? { testRunId, claimed } : undefined
}

async function release(scope: MessageScope, claimed: string, { recordsJson, savedRun }: MessageOffer, error: unknown) {
  const failure = error instanceof ServiceError ? error.message.slice(0, 500) : 'Something went wrong. Try again.'
  await prisma.projectConversationMessage.updateMany({
    where: { id: scope.messageId, recordsJson: claimed },
    data: {
      recordsJson: JSON.stringify(withRun(recordsJson, { environmentId: savedRun.environmentId, failure })),
    },
  })
}

async function nextRunName(targetProjectId: string, name: string) {
  const where: Prisma.TestRunWhereInput = { targetProjectId, name: { startsWith: name } }
  for (let next = (await prisma.testRun.count({ where })) + 1; ; next += 1) {
    const candidate = next === 1 ? name : `${name} (${next})`
    if (!(await isTestRunNameTaken(candidate, targetProjectId))) return candidate
  }
}

async function start(scope: MessageScope, offered: MessageOffer) {
  const { review } = offered
  const name = await nextRunName(scope.targetProjectId, review.name)
  const claimed = await claim(scope, offered, name)
  // Another click or tab already started it. The chat shows that run.
  if (!claimed) return
  const { testRunId } = claimed
  try {
    await createIndependentAuthoredCapsuleTestRun({
      id: testRunId,
      targetProjectId: scope.targetProjectId,
      environmentId: review.environment.id,
      name,
      selections: review.tests.map(test => ({ testCaseId: test.id, testSuiteId: test.suiteId })),
    })
  } catch (error) {
    await release(scope, claimed.claimed, offered, error)
    return
  }
  try {
    await new RuntimeCapsuleTestRunService().startIndependentAuthored({ testRunDbId: testRunId })
  } catch (error) {
    // The run now exists and records why it stopped. Its card shows that.
    console.error('A test run started from Chat could not begin:', error)
  }
}

/** Review the exact saved case selection without starting a browser or invoking the legacy runner. */
async function nativeCases(targetProjectId: string, review: MessageOffer['review']) {
  if (
    !review.tests.length ||
    review.tests.length > 50 ||
    (process.env.APPRAISE_ENGINE_NATIVE_INDEPENDENT_TARGETS !== '1' && review.tests.some(test => test.mayChangeData))
  )
    throw new ServiceError(
      'The native preview admits 1–50 read-only saved tests. Review changing tests separately.',
      'CONFLICT',
      409,
    )
  const ids = review.tests.map(test => test.id)
  const rows = await prisma.testCase.findMany({
    where: { id: { in: ids }, targetProjectId, archivedAt: null },
    select: { id: true, updatedAt: true },
    orderBy: { id: 'asc' },
  })
  if (rows.length !== ids.length || new Set(ids).size !== ids.length)
    throw new ServiceError('The selected saved tests changed. Review again.', 'CONFLICT', 409)
  return rows.map(row => ({ caseId: row.id, expectedUpdatedAt: row.updatedAt }))
}

export async function prepareReviewedNativeChatRun(scope: MessageScope, reviewHash: string) {
  if (process.env.APPRAISE_ENGINE_NATIVE_REVIEW !== '1')
    throw new ServiceError('Native source review is not enabled.', 'CONFLICT', 409)
  const offered = await readMessageOffer(scope)
  if (offered.savedRun.testRunId || offered.review.hash !== reviewHash)
    throw new ServiceError(
      'These tests changed or already started. Reload this chat and review again.',
      'CONFLICT',
      409,
    )
  const cases = await nativeCases(scope.targetProjectId, offered.review)
  const { prepareSavedNativeSelectionInTransaction } = await import('@/services/engine-native/saved-scenario-source')
  const prepared = await prisma.$transaction(
    tx => prepareSavedNativeSelectionInTransaction(tx, { projectId: scope.targetProjectId, cases }),
    { timeout: 30000 },
  )
  if (prepared.artifact.stepMappings.some(m => m.action.id === 'browser.forms.fill.configured.credential'))
    throw new ServiceError('Review this credential environment and source in Create Run.', 'CONFLICT', 409)
  let targetReview: { hash: string; baseUrl: string; changesData: boolean } | undefined
  if (process.env.APPRAISE_ENGINE_NATIVE_INDEPENDENT_TARGETS === '1') {
    const env = await prisma.environment.findFirst({
      where: {
        id: offered.review.environment.id,
        targetProjectId: scope.targetProjectId,
        archivedAt: null,
        credentialState: 'NONE',
        username: null,
        passwordEnvironmentVariable: null,
      },
      select: { id: true, baseUrl: true, scopeVersion: true },
    })
    if (!env) throw new ServiceError('Select a registered anonymous environment.', 'CONFLICT', 409)
    const { independentNativeTargetUrl, makeIndependentNativeTargetReview } =
      await import('@/lib/engine-native/independent-target')
    const baseUrl = independentNativeTargetUrl(env.baseUrl, true)
    const sealed = makeIndependentNativeTargetReview({
      version: 1,
      projectId: scope.targetProjectId,
      environmentId: env.id,
      scopeVersion: env.scopeVersion,
      baseUrl,
      engine: prepared.artifact.engine,
      artifactHash: prepared.artifactHash,
      ...(prepared.changesData ? { allowDataChanges: true as const } : {}),
    })
    targetReview = { hash: sealed.hash, baseUrl, changesData: prepared.changesData }
  }
  return {
    targetReview,
    artifactHash: prepared.artifactHash,
    engine: prepared.artifact.engine,
    executableHash: prepared.artifact.executableHash,
    files: prepared.artifact.files.map(({ path, source }) => ({ path, source })),
  }
}

async function startNativeChatRun(
  scope: MessageScope,
  offered: MessageOffer,
  artifactHash: string,
  independentTargetHash?: string,
  approveDataChanges?: boolean,
) {
  const { review } = offered
  if (process.env.APPRAISE_ENGINE_NATIVE_INDEPENDENT_TARGETS === '1' && !independentTargetHash)
    throw new ServiceError('Review the exact native target before starting.', 'CONFLICT', 409)
  const cases = await nativeCases(scope.targetProjectId, review)
  const name = await nextRunName(scope.targetProjectId, review.name)
  const claimed = await claim(scope, offered, name)
  if (!claimed) return
  try {
    const { startSavedNativeQualification, defaultNativeQualificationRoot } =
      await import('@/services/engine-native/run-qualification')
    await startSavedNativeQualification({
      client: prisma,
      projectId: scope.targetProjectId,
      ...cases[0]!,
      additionalCases: cases.slice(1),
      artifactHash,
      independentTargetHash,
      approveDataChanges,
      requestId: claimed.testRunId,
      managedRoot: defaultNativeQualificationRoot(),
      createQualificationTestRun: true,
      requireCredentialTargetReview: true,
      runSelection: {
        id: claimed.testRunId,
        name,
        environmentId: review.environment.id,
        membership: review.tests.map(test => ({ testCaseId: test.id, testSuiteId: test.suiteId })),
        tagIds: [],
      },
    })
  } catch (error) {
    // No admitted TestRun exists if startup rejects. Require another review; never fall back to Cucumber.
    await release(
      scope,
      claimed.claimed,
      offered,
      error instanceof ServiceError
        ? error
        : new ServiceError(
            'Native source or the selected environment is not eligible. Review the exact source again.',
            'CONFLICT',
            409,
          ),
    )
  }
}

/** The person pressed Run on the exact list they were shown. */
export async function startReviewedTestRun(
  scope: MessageScope,
  reviewHash: string,
  artifactHash?: string,
  independentTargetHash?: string,
  approveDataChanges?: boolean,
) {
  const offered = await readMessageOffer(scope)
  if (offered.savedRun.testRunId) return
  if (offered.review.hash !== reviewHash)
    throw new ServiceError('These tests changed after you opened this chat. Check the updated list.', 'CONFLICT', 409)
  if (process.env.APPRAISE_ENGINE_NATIVE_REVIEW === '1') {
    if (!artifactHash)
      throw new ServiceError('Review the exact native source before starting this run.', 'CONFLICT', 409)
    await startNativeChatRun(scope, offered, artifactHash, independentTargetHash, approveDataChanges)
    return
  }
  if (artifactHash || independentTargetHash || approveDataChanges)
    throw new ServiceError('Native source review is not enabled.', 'CONFLICT', 409)
  await start(scope, offered)
}

/** The person asked for this run in their own words. It starts at once only if no test can change anything. */
export async function startReadingTestRun(scope: MessageScope) {
  // Native code must be visible and explicitly reviewed before any executable run.
  if (process.env.APPRAISE_ENGINE_NATIVE_REVIEW === '1') return
  const offered = await readMessageOffer(scope)
  if (offered.savedRun.testRunId || offered.review.tests.some(test => test.mayChangeData)) return
  await start(scope, offered)
}

/** What the card shows once the run exists: each test's state, and why any of them failed. */
export async function readSavedRunOutcome(targetProjectId: string, testRunId: string) {
  const progress = await readTestRunProgress(testRunId, targetProjectId)
  if (!progress) return null
  const run = await prisma.testRun.findFirst({
    where: { id: testRunId, targetProjectId },
    select: {
      evidenceHealth: true,
      environment: { select: { name: true } },
      reports: { select: { id: true }, orderBy: { createdAt: 'desc' }, take: 1 },
    },
  })
  if (!run) return null
  const active = progress.status !== 'COMPLETED' && progress.status !== 'CANCELLED'
  const report = active ? undefined : run.reports[0]
  const failures = report ? await readSortedFailures({ targetProjectId, reportId: report.id }) : []
  const tests = progress.cases.map(({ id, title, state }) => ({
    id,
    title,
    state,
    failure: failures.find(item => item.testRunTestCaseId === id)?.failure,
  }))
  const passed = tests.filter(test => test.state === 'PASSED').length
  const failed = tests.filter(test => test.state === 'FAILED').length
  const outcome = active
    ? 'Running'
    : progress.status === 'CANCELLED'
      ? 'Cancelled'
      : [passed && `${passed} passed`, failed && `${failed} failed`].filter(Boolean).join(', ') || 'No results'
  return {
    active,
    summary: `${outcome} on ${run.environment.name}`,
    tests,
    stopped: !active && run.evidenceHealth === 'infrastructure_failure' ? runnerFailure : undefined,
  }
}
