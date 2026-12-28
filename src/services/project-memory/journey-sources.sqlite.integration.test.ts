import { randomUUID } from 'node:crypto'
import { expect, it, onTestFinished, vi } from 'vitest'
import { approveConversationAnalysis } from '@/services/conversation/conversation-analysis-review'
import { readBrowserGrant, saveBrowserRecord } from '@/services/coordinator/analysis-browser-grant'
import { startAppManagedAnalysis } from '@/services/coordinator/app-managed-analysis-service'
import { takeAutonomousStep } from '@/services/coordinator/journey-autonomy-service'
import { trustedHumanCoordinatorSession } from '@/services/coordinator/quality-journey-coordinator-session'
import {
  createAppManagedJourney,
  submitDurableQualityJourneyCommand,
} from '@/services/coordinator/quality-journey-service'
import { createProviderFixture } from '@/test/quality-journey-provider-fixture'
import { journeySources } from './journeys'
import { snapshot } from './ledger'

const accountKey = 'a'.repeat(64)
const model = 'gpt-6.1-sol'
const statement = 'Browse the catalog'
const acceptanceSignals = ['“New catalog” appears.']

// The provider and the browser capture are synthetic. Start, submission,
// publication, both approval paths and evidence validation use actual services.
vi.mock('@/services/coordinator/chatgpt-journey-sender', () => ({
  bindChatGptJourneySender: async () => ({
    accountKey,
    model,
    requestEnded: () => true,
    assertCurrentAccount: async () => {},
    run: async (prompt: string) => {
      const task = JSON.parse(prompt.split('\n\n').find(part => part.startsWith('{'))!)
      return JSON.stringify({
        toolName: 'quality_journey_analysis_submit',
        arguments: {
          idempotencyKey: task.submissionIdempotencyKey,
          charter: {
            charterId: 'catalog',
            analysisRevisionId: 'catalog-review',
            cycleId: task.cycleId,
            requirementRevisionId: task.requirementRevisionId,
            objectives: [statement],
            scope: { included: [statement], excluded: [] },
            actors: [],
            requirements: [{ requirementId: 'browse', statement, sourceRefs: ['intake.objective'] }],
            obligations: [
              {
                requirementId: 'browse',
                obligationId: 'open',
                statement: 'Click “Browse” in the main area.',
                acceptanceSignals,
              },
            ],
            acceptanceSignals,
            constraints: [],
            assumptions: [],
            risks: [],
            retiredRequirementIds: [],
            questions: [],
            resolvedQuestionAnswerIds: [],
          },
        },
      })
    },
  }),
}))

it.each(['DIRECT', 'DELEGATED'] as const)(
  'keeps public controls separate from a %s approval and refuses drift',
  async mode => {
    const f = await createProviderFixture()
    onTestFinished(f.cleanup)
    const {
      client: db,
      scope: { targetProjectId },
    } = f
    const environment = await db.environment.create({
      data: { name: 'Demo', targetProjectId, baseUrl: 'http://127.0.0.1:44321/catalog' },
    })
    const { journey } = await createAppManagedJourney(
      {
        targetProjectId,
        idempotencyKey: 'browse',
        managedWorkerProvider: 'CHATGPT',
        managedWorkerModel: model,
        managedChatGptAccountKey: accountKey,
        autonomy: mode === 'DIRECT' ? 'ASK' : 'BALANCED',
        requirement: { objective: statement, environmentIds: [environment.id] },
      },
      db,
    )
    const scope = { journeyId: journey.journeyId, targetProjectId }
    const grant = await readBrowserGrant(db, scope)
    await submitDurableQualityJourneyCommand(
      {
        schemaVersion: 'appraise.quality-journey/v1',
        ...scope,
        actor: 'USER',
        command: 'SUBMIT_REQUIREMENT',
        commandId: 'catalog-intake',
        idempotencyKey: 'catalog-intake',
        expectedStateHash: journey.stateHash,
        inputArtifactRefs: [],
        payload: {
          journeyRevisionId: journey.activeRevisionIds.journey,
          requirementHash: grant!.grant.requirementHash,
        },
      },
      db,
      trustedHumanCoordinatorSession,
    )
    const control = { role: 'button', name: 'Browse', enabled: true, region: 'main' }
    const page = { observed: true, controls: [control] }
    await saveBrowserRecord(db, scope, grant!.cycleId, 'ANALYSIS_BROWSER_RESULT', {
      grantHash: grant!.hash,
      pages: [
        { ...page, path: '/catalog' },
        {
          ...page,
          path: '/archive-list',
          controls: [
            { ...control, enabled: false },
            { ...control, enabled: false },
          ],
        },
        { ...page, path: '/private', access: 'PROJECT_SESSION' },
        { ...page, path: '/partial', partial: true },
      ],
    })
    const state = () => db.qualityJourney.findUniqueOrThrow({ where: { id: scope.journeyId } })
    const read = (key = accountKey) =>
      db.$transaction(tx => journeySources(tx, { projectId: targetProjectId, accountKey: key }))
    await startAppManagedAnalysis({ ...scope, expectedStateHash: (await state()).stateHash }, db)
    const pending = await state()
    const memory = (index = false) =>
      db.$transaction(tx => snapshot(tx, { projectId: targetProjectId, accountKey }, index))
    const beforeApproval = await memory(true)
    const controls = await read()
    expect(controls).toMatchObject([
      { kind: 'OBSERVATION', subject: 'Browse', route: '/catalog', value: 'Visible and enabled' },
      { kind: 'OBSERVATION', subject: 'Browse', route: '/archive-list', value: 'Visible and disabled' },
    ])
    expect(controls[0].group).toBe(controls[1].group)
    expect(await read('b'.repeat(64))).toEqual([])
    if (mode === 'DIRECT') {
      await db.$transaction(tx =>
        approveConversationAnalysis(tx, {
          ...scope,
          conversationId: randomUUID(),
          key: 'approve',
          revisionId: 'catalog-review',
          reviewHash: pending.analysisReviewHash!,
          stateHash: pending.stateHash,
          discoveryTargetUrl: environment.baseUrl,
        }),
      )
    } else {
      expect(await takeAutonomousStep({ ...scope, expectedStateHash: pending.stateHash }, 'APPROVE_CRITERIA', db)).toBe(
        true,
      )
    }
    const approved = await read()
    // Another tab can approve without refreshing the index. Invalidate the
    // prior grant even though a read-only continuation writes no new pointers.
    const pendingRefresh = await memory()
    expect(pendingRefresh.sourceVersion).not.toBe(beforeApproval.sourceVersion)
    expect(pendingRefresh.entries.some(e => e.kind === 'REQUIREMENT')).toBe(false)
    const refreshed = await memory(true)
    expect(refreshed.entries.find(e => e.kind === 'REQUIREMENT')?.status).toBe(
      mode === 'DIRECT' ? 'ESTABLISHED' : 'PROVISIONAL',
    )
    expect(approved).toMatchObject([{ kind: 'REQUIREMENT', mode, value: statement, route: '/catalog' }, ...controls])
    expect(await db.qualityJourneyAnalysisDecision.findFirst({ where: { journeyId: scope.journeyId } })).toMatchObject({
      actor: 'USER',
      approvalMode: mode,
    })
    if (mode === 'DIRECT') {
      const group = await db.locatorGroup.findFirstOrThrow({ where: { targetProjectId, route: '/catalog' } })
      await db.module.update({ where: { id: group.moduleId }, data: { archivedAt: new Date() } })
    } else {
      await db.environment.update({ where: { id: environment.id }, data: { scopeVersion: { increment: 1 } } })
    }
    expect(await read()).toEqual([])
  },
  30000,
)
