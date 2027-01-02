import { randomUUID } from 'node:crypto'
import type { PrismaClient, Prisma } from '@prisma/client'
import { z } from 'zod'
import { readJourneyAutonomy } from '@/lib/quality-journey/autonomy'
import { hashQualityJourneyExecutionValue as hash } from '@/lib/quality-journey/execution-contracts'
import { qualityJourneyTriageReportSchema } from '@/lib/quality-journey/triage-contracts'
import type { TriageInput } from './quality-journey-triage-input'
import { checkBrowserScope, readBrowserGrant } from './analysis-browser-grant'
import { withAppManagedWorker } from './app-managed-worker-pool'
import { verifiedReportBytes } from './journey-stage-gate'
import { createInvestigationBrowser, investigationRoutes } from './investigator-browser'
import { frozenSchema } from './journey-design-knowledge'
import { readAssessment } from './investigation-result'
import { assessEvidence, readAdaptive, assessmentHash, type AdaptiveResult } from './adaptive-assessment'
import { investigationLimits, experimentSchema, observationSchema, type Observation } from './investigation-tools'
import { readAgentMemory } from './agent-memory'
import { projectDataForProvider } from '../conversation/shared-project-data'
import { shareableKnowledge } from './project-understandings'

type Scope = { journeyId: string; targetProjectId: string; reportId: string; scenarioId?: string }
type View = {
  status: 'unavailable' | 'ready' | 'running' | 'failed' | 'complete'
  scenarioId?: string
  scenarios?: { id: string; title: string }[]
  message?: string
  retryable?: boolean
  auto?: boolean
  canInvestigate?: boolean
  prior?: { attemptId: string; result: { verdict: string; triager: string } }[]
  observations?: { probe: string; outcome: string; detail?: string }[]
} & Partial<Omit<AdaptiveResult, 'observations'>>
const unavailable = { status: 'unavailable' } as const
const lease = investigationLimits.leaseMs

const featureSchema = z.array(
  z.object({
    elements: z.array(
      z.object({
        tags: z.array(z.object({ name: z.string() })).default([]),
        steps: z.array(
          z.object({
            name: z.string().optional(),
            result: z.object({ status: z.string().optional(), error_message: z.string().optional() }).optional(),
          }),
        ),
      }),
    ),
  }),
)

export function reportedSteps(bytes: Uint8Array, id?: string) {
  const parsed = featureSchema.safeParse(JSON.parse(Buffer.from(bytes).toString()))
  if (!parsed.success) return []
  const cases = parsed.data.flatMap(f => f.elements).filter(c => !id || c.tags.some(t => t.name === '@tc_' + id))
  if (cases.length !== 1) return []
  const named = cases[0].steps.filter(s => s.name || s.result?.status === 'failed')
  const firstFailure = named.findIndex(s => s.result?.status === 'failed')
  return named.slice(Math.max(0, firstFailure - 12), firstFailure + 5).map(s => ({
    operation: s.name?.slice(0, 220),
    status: s.result?.status,
    ...(s.result?.error_message && { message: s.result.error_message.split('\n')[0].slice(0, 280) }),
  }))
}
async function context(db: Prisma.TransactionClient, scope: Scope) {
  const { journeyId, targetProjectId, reportId } = scope
  const j = await db.qualityJourney.findFirst({
    where: { id: journeyId, targetProjectId, activeTriageReportId: reportId, hostingMode: 'APP_SERVER_LOCAL_V1' },
    include: {
      designer: { select: { planJson: true, discoveryRevisionId: true } },
      activeDiscoveryRevision: {
        select: {
          id: true,
          journeyId: true,
          targetProjectId: true,
          status: true,
          scoutScopeJson: true,
          analysisApprovalContentHash: true,
        },
      },
      activeTriageReport: {
        include: {
          review: true,
          investigation: true,
          investigations: { orderBy: { attempts: 'desc' } },
          assignment: { include: { executionCycle: true } },
        },
      },
    },
  })
  const r = j?.activeTriageReport
  if (!j || !r || r.journeyId !== journeyId) return
  const report = qualityJourneyTriageReportSchema.parse(JSON.parse(r.reportJson))
  const source: TriageInput = JSON.parse(r.assignment.inputJson)
  const cycle = r.assignment.executionCycle
  if (
    report.reportRevisionId !== reportId ||
    report.cycleId !== j.activeCycleId ||
    cycle.cycleId !== report.cycleId ||
    cycle.id !== report.executionCycleId ||
    source.executionCycleId !== cycle.id ||
    cycle.targetProjectId !== targetProjectId ||
    cycle.journeyId !== journeyId ||
    source.cycleId !== report.cycleId ||
    source.journeyId !== journeyId ||
    source.targetProjectId !== targetProjectId ||
    hash(source) !== report.inputHash ||
    hash({ report, source }) !== r.contentHash
  )
    return
  const candidates = source.runs.filter(
    run =>
      run.evidence.result === 'FAILED' &&
      run.evidence.evidenceHealth === 'valid' &&
      run.evidence.status === 'COMPLETED' &&
      Array.isArray(run.evidence.missingArtifacts) &&
      !run.evidence.missingArtifacts.length &&
      report.findings.some(
        f =>
          f.kind === 'INCONCLUSIVE' &&
          f.testRunId === run.testRunId &&
          f.evidenceReceiptId === run.evidenceReceiptId &&
          f.scenarioRevisionId === run.scenarioRevisionId,
      ),
  )

  const scenarios = candidates.map(item => {
    const intent = source.scenarios.find(s => s.revisionId === item.scenarioRevisionId)?.intent
    return { id: item.scenarioRevisionId, title: typeof intent?.title === 'string' ? intent.title : 'Failed scenario' }
  })
  const run = scope.scenarioId ? candidates.find(c => c.scenarioRevisionId === scope.scenarioId) : candidates[0]
  if (!run) return
  const scenario = source.scenarios.find(s => s.revisionId === run.scenarioRevisionId)
  if (!scenario) return
  const rows = r.investigations.filter(i => i.scenarioId === run.scenarioRevisionId)
  const requirements = source.analysis.content.requirements
    .filter(req => scenario.intent.requirementIds?.includes(req.requirementId))
    .map(req => req.statement)
  const plan = j.designer?.planJson ? JSON.parse(j.designer.planJson) : null
  const discovery = j.activeDiscoveryRevision
  const frozen =
    discovery &&
    discovery.id === j.designer?.discoveryRevisionId &&
    discovery.journeyId === journeyId &&
    discovery.targetProjectId === targetProjectId &&
    discovery.status === 'COMPLETED' &&
    discovery.analysisApprovalContentHash === plan?.approval
      ? frozenSchema.parse(JSON.parse(discovery.scoutScopeJson))
      : null
  const opening = z.array(z.object({ action: z.string() })).safeParse(scenario.intent.steps)
  const start = opening.success ? /^Open (\/\S*) as a visitor$/.exec(opening.data[0]?.action ?? '')?.[1] : undefined
  const binding = {
    journeyId,
    targetProjectId,
    reportId,
    reportHash: r.contentHash,
    scenarioId: run.scenarioRevisionId,
  }
  const fingerprint = hash([
    j.stateHash,
    j.managedWorkerProvider,
    j.managedWorkerModel,
    j.managedWorkerEffort,
    j.managedChatGptAccountKey,
    j.autonomy,
    r.contentHash,
    cycle.environmentId,
    j.designer?.planJson ?? null,
    frozen,
  ])
  return {
    binding,
    fingerprint,
    run,
    env: cycle.environmentId,
    frozen,
    start,
    active: j.status === 'ACTIVE' && j.stage === 'REPORT_REVIEW' && !r.review,
    auto: readJourneyAutonomy(j.autonomy) !== 'ASK',
    rows,
    legacy: r.investigation,
    scenario,
    requirements,
    scenarios,
    allowInteraction: plan?.allowSearch === true,
    approvedControls: z
      .array(z.object({ kind: z.enum(['activate', 'type']), route: z.string(), fieldName: z.string() }))
      .catch([])
      .parse(
        Array.isArray(plan?.probes)
          ? plan.probes.filter((probe: { kind?: string }) => probe?.kind === 'activate' || probe?.kind === 'type')
          : [],
      ),
    loadResources: plan?.loadResources === true,
    stateHash: j.stateHash,
  }
}
type Context = NonNullable<Awaited<ReturnType<typeof context>>>

async function browserScope(db: Prisma.TransactionClient, scope: Scope, ctx: Context) {
  const saved = await readBrowserGrant(db, scope)
  const grant = saved?.grant
  if (
    !saved ||
    !grant?.recheck ||
    grant.sessionId ||
    !grant.extended ||
    grant.environmentId !== ctx.env ||
    grant.sensitiveStart
  )
    return null
  await checkBrowserScope(db, scope, grant)
  const base = new URL(grant.baseUrl)
  const routes = investigationRoutes(grant, ctx.start, ctx.frozen, saved.pages)
  if (!routes.length) return null
  return {
    pageText: !!grant.pageText,
    scope: {
      journeyId: scope.journeyId,
      targetProjectId: scope.targetProjectId,
      environmentId: grant.environmentId,
      scopeHash: saved.hash,
      origin: base.origin,
      routes,
      allowSearch: ctx.allowInteraction || ctx.approvedControls.length > 0,
      ...(ctx.loadResources && { loadResources: true as const }),
    },
  }
}

async function evidenceContext(client: PrismaClient, ctx: Context) {
  const { targetProjectId } = ctx.binding
  const bytes = await verifiedReportBytes(client, targetProjectId, ctx.run)
  if (!bytes) throw new Error('Sealed report is unavailable')
  const { title, narrative, steps, expectedSignals } = ctx.scenario.intent
  const approvedSteps = Array.isArray(steps)
    ? steps.slice(0, 30).map(s => ({ action: s.action, expected: s.expected }))
    : undefined
  const subject = { title, narrative, steps: approvedSteps, expectedSignals, requirements: ctx.requirements }
  const memory = (await readAgentMemory(client, targetProjectId, JSON.stringify(subject), ctx.binding.reportId))
    .filter(m => !m.summary.investigation)
    .slice(0, 8)
    .map(m => m.summary)
  const sealedSteps = reportedSteps(bytes, ctx.run.testCaseId)
  const context = JSON.stringify(
    await projectDataForProvider(
      targetProjectId,
      {
        approvedScenario: subject,
        sealedExecution: { result: ctx.run.evidence.result, steps: sealedSteps },
        understandings: memory,
      },
      client,
    ),
  )
  return { context, memoryCount: memory.length, hasFailure: sealedSteps.some(step => step.status === 'failed') }
}

async function execute(client: PrismaClient, scope: Scope, ctx: Context, attemptId: string) {
  const where = { ...ctx.binding, attemptId, status: 'running' }
  const signal = AbortSignal.timeout(lease - 15000)
  try {
    await withAppManagedWorker(
      { ...scope, expectedStateHash: ctx.stateHash, role: 'INVESTIGATOR', investigationId: attemptId },
      client,
      async worker => {
        const browser = await browserScope(client, scope, ctx)
        async function check(tx: Prisma.TransactionClient, phase: string) {
          signal.throwIfAborted()
          const current = await context(tx, scope)
          if (
            !current?.active ||
            current.fingerprint !== ctx.fingerprint ||
            current.rows[0]?.attemptId !== attemptId ||
            hash(await browserScope(tx, scope, current)) !== hash(browser) ||
            !(await tx.journeyInvestigationAttempt.updateMany({ where, data: { phase: 'boundary:' + phase } })).count
          )
            throw new Error('Investigation scope changed')
        }
        await client.$transaction(async tx => {
          await worker.assertSetup(tx)
          await check(tx, 'investigator')
          await worker.arm(tx, attemptId)
        })
        const { context: background, memoryCount, hasFailure } = await evidenceContext(client, ctx)
        const { assessInvestigation } = await import('./investigator-provider')
        const observed: Observation[] = []
        const executed: z.infer<typeof experimentSchema>[] = []
        let providerCleanupVerified = () => true
        const answer = await worker.run(
          workerSignal => {
            const boundedSignal = AbortSignal.any([signal, workerSignal])
            const agentBrowser = browser && createInvestigationBrowser({ ...browser, signal: boundedSignal })
            return assessInvestigation(
              {
                ...scope,
                attemptId,
                context: background,
                routes: browser?.scope.routes ?? [],
                signal: boundedSignal,
                providerDispatchStarted: observeCleanup => {
                  providerCleanupVerified = observeCleanup
                },
                providerCleanupChecked: verified => {
                  if (verified) providerCleanupVerified = () => true
                },
                run: async input => {
                  await check(client, 'browser')
                  const action = experimentSchema.parse(input)
                  if (executed.length >= investigationLimits.maximum) throw new Error('Investigation limit reached')
                  executed.push(action)
                  const safe = await projectDataForProvider(scope.targetProjectId, action, client)
                  const observation =
                    agentBrowser &&
                    browser?.scope.routes.includes(action.route) &&
                    (action.tool === 'inspect' ||
                      ctx.allowInteraction ||
                      ctx.approvedControls.some(
                        control =>
                          control.route === action.route &&
                          control.fieldName === action.field &&
                          ((control.kind === 'activate' && action.tool === 'activate') ||
                            (control.kind === 'type' && action.tool === 'fill')),
                      )) &&
                    hash(safe) === hash(action) &&
                    shareableKnowledge(JSON.stringify(action))
                      ? await agentBrowser.run(action)
                      : { probe: action.purpose, outcome: 'blocked', detail: 'Outside approved browser scope.' }
                  const result = observationSchema.parse(
                    await projectDataForProvider(scope.targetProjectId, observation, client),
                  )
                  observed.push(result)
                  await check(client, 'investigator')
                  return result
                },
                beforeTriage: () => check(client, 'triager'),
              },
              client,
            )
          },
          () => providerCleanupVerified(),
        )
        if (hash(answer.observations) !== hash(observed) || hash(answer.experiments) !== hash(executed))
          throw new Error('Experiment ledger mismatch')
        const result = assessEvidence({ ...answer, contextHash: hash(background), memoryCount, hasFailure })
        if (result.behaviors) result.behaviors = result.behaviors.filter(b => shareableKnowledge(JSON.stringify(b)))
        if (!shareableKnowledge(result.learning)) result.learning = ''
        if (!(await verifiedReportBytes(client, scope.targetProjectId, ctx.run))) throw new Error('Evidence changed')
        await client.$transaction(async tx => {
          await check(tx, 'complete')
          await tx.journeyInvestigationAttempt.updateMany({
            where,
            data: {
              status: 'complete',
              resultJson: JSON.stringify(result),
              resultHash: assessmentHash(where, result),
              completedAt: new Date(),
            },
          })
        })
      },
    )
  } catch (error) {
    console.warn(
      'Investigation stopped',
      error instanceof Error ? error.name : 'error',
      error instanceof z.ZodError ? error.issues.map(i => i.path) : '',
    )
    await client.journeyInvestigationAttempt.updateMany({ where, data: { status: 'failed', completedAt: new Date() } })
  }
}

export async function investigation(
  client: PrismaClient,
  scope: Scope,
  mode: 'read' | 'start' | 'retry' | 'auto',
  schedule: (task: () => Promise<void>) => void,
): Promise<View> {
  const ctx = await context(client, scope)
  if (!ctx) return unavailable
  const { scenarios, binding, rows } = ctx
  const info = { scenarios, scenarioId: binding.scenarioId }
  const row = rows[0]
  const legacy = readAssessment(ctx.legacy, binding)
  const earlier = rows.slice(1).flatMap(r => {
    const result = readAdaptive(r, binding)
    return result ? [{ attemptId: r.attemptId, result: { verdict: result.verdict, triager: result.triager } }] : []
  })
  if (legacy && ctx.legacy) {
    earlier.push({ attemptId: ctx.legacy.attemptId, result: legacy })
    for (const previous of legacy.prior ?? []) earlier.push({ attemptId: previous.attemptId, result: previous.result })
  }
  // Retry limits apply per investigation protocol. Preserve the earlier assessments.
  const attempts = rows.filter(r => r.phase.startsWith('boundary:') || readAdaptive(r, binding)?.stopReason).length
  const retainedWorker = row
    ? await client.qualityJourneyManagedWorkerSlot.findFirst({
        where: {
          journeyId: scope.journeyId,
          targetProjectId: scope.targetProjectId,
          reservationId: { startsWith: `investigation:${row.attemptId}:` },
          setupExpiresAt: { gt: new Date() },
        },
        select: { id: true },
      })
    : null
  let upgrade = false
  if (row?.status === 'complete') {
    const result = readAdaptive(row, binding)
    if (!result) return unavailable
    upgrade = ctx.active && !result.stopReason && !retainedWorker
    const retryable = ctx.active && attempts < 3 && result.verdict === 'INCONCLUSIVE' && !retainedWorker
    if (!(upgrade && mode === 'start') && (!retryable || mode !== 'retry'))
      return { ...info, status: 'complete', ...result, prior: earlier, retryable, canInvestigate: upgrade }
  }
  if (retainedWorker && (row?.status !== 'running' || Date.now() - row.startedAt.getTime() >= lease))
    return {
      ...info,
      status: 'failed',
      retryable: false,
      message: 'The investigation provider has not confirmed cleanup. Reconcile the provider before another attempt.',
    }
  if (!row && legacy && mode !== 'start') return { ...info, status: 'complete', ...legacy, canInvestigate: ctx.active }
  if (!ctx.active || (mode === 'auto' && !ctx.auto)) return { ...info, status: 'unavailable' }
  if (row?.status === 'running' && Date.now() - row.startedAt.getTime() < lease) return { ...info, status: 'running' }
  if (row && !upgrade && (mode !== 'retry' || attempts >= 3))
    return {
      ...info,
      status: 'failed',
      retryable: attempts < 3,
      message:
        'Investigation stopped during ' + row.phase.replace(/^boundary:/, '') + '. The original report is unchanged.',
    }
  if (!row && mode === 'retry') return unavailable
  if (mode === 'read') return { ...info, status: 'ready', auto: ctx.auto }
  const attemptId = randomUUID()
  try {
    await client.$transaction(async tx => {
      if (row?.status === 'running') {
        const expired = await tx.journeyInvestigationAttempt.updateMany({
          where: { attemptId: row.attemptId, status: 'running' },
          data: { status: 'expired', completedAt: new Date() },
        })
        if (!expired.count) throw new Error('Investigation changed')
      }
      await tx.journeyInvestigationAttempt.create({
        data: { ...binding, attemptId, attempts: (row?.attempts ?? 0) + 1, status: 'running', phase: 'boundary:setup' },
      })
    })
  } catch (error) {
    if ((error as { code?: string }).code !== 'P2002') throw error
    return { ...info, status: 'running' }
  }
  schedule(() => execute(client, { ...scope, scenarioId: binding.scenarioId }, ctx, attemptId))
  return { ...info, status: 'running' }
}
export async function investigateAutomatically(
  client: PrismaClient,
  scope: { journeyId: string; targetProjectId: string },
) {
  const j = await client.qualityJourney.findFirst({
    where: { id: scope.journeyId, targetProjectId: scope.targetProjectId },
    select: { activeTriageReportId: true, autonomy: true },
  })
  if (!j?.activeTriageReportId || readJourneyAutonomy(j.autonomy) === 'ASK') return
  const target = {
    journeyId: scope.journeyId,
    targetProjectId: scope.targetProjectId,
    reportId: j.activeTriageReportId,
  }
  const ctx = await context(client, target)
  for (const scenario of ctx?.scenarios ?? []) {
    let task: (() => Promise<void>) | undefined
    await investigation(client, { ...target, scenarioId: scenario.id }, 'auto', fn => {
      task = fn
    })
    await task?.()
  }
}
