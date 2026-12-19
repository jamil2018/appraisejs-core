import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PrismaClient } from '@prisma/client'
import { expect, it, vi } from 'vitest'
import { copyMigratedTestDatabase } from '@/test/migrated-test-database'
import { seedPreparedJourneyExecution } from '@/test/prepared-journey-execution-fixture'
import {
  grantQualityJourneyExecutionConsent,
  registerQualityJourneyExecutionRuntimeAdapter,
  resetQualityJourneyExecutionRuntimeAdapter,
  startQualityJourneyExecution,
} from '@/services/coordinator/quality-journey-execution-service'
import { groupedEvidence } from '@/services/coordinator/quality-journey-runtime-service'
import { historicalRunChoices } from '@/services/test-run/historical-rerun-service'
import { loadJourneyCapsuleSource } from './journey-source'
import { RuntimeCapsuleMaterializer } from './materializer'
import { RuntimeCapsulePreflight } from './preflight'

it.each(['grouped', 'duplicate case', 'native'] as const)(
  'reserves %s Journey runs and dry-runs a grouped Cucumber capsule',
  async mode => {
    if (mode === 'native') {
      vi.stubEnv('APPRAISE_NATIVE_JOURNEY_PROJECT', 'target-execution')
      vi.stubEnv('APPRAISE_NATIVE_JOURNEY_TARGET', 'playwright')
    }
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'appraise-journey-group-'))
    const root = path.join(workspace, '.appraise')
    const db = path.join(workspace, 'fixture.db')
    const client = new PrismaClient({ datasources: { db: { url: `file:${db}?connection_limit=1` } } })
    // Keep the real reservation, capture, materialization and preflight. Stop before background launch.
    registerQualityJourneyExecutionRuntimeAdapter({
      start: async () => undefined,
      cancel: async () => undefined,
      reconcile: async () => undefined,
    })
    try {
      await copyMigratedTestDatabase(db)
      const seed = await seedPreparedJourneyExecution(client, workspace, {
        actualOperationId: 'browser.navigation.navigate.to.environment.base.url',
        capsuleCount: 2,
        separateSuites: mode !== 'duplicate case',
        realRuntime: true,
        verifiedApproval: true,
        consentFixture: true,
      })
      const input = {
        targetProjectId: seed.targetProjectId,
        journeyId: seed.journeyId,
        preparedRuntimeCapsuleIds: seed.preparedRuntimeCapsuleIds,
        environmentId: 'environment-execution',
        expectedStateHash: seed.stateHash,
        idempotencyKey: 'grouped-cucumber',
      }
      let started = await startQualityJourneyExecution(input, client)
      if ('consentRequired' in started) {
        const { executionConsentId, scopeHash } = started.consentRequired
        await grantQualityJourneyExecutionConsent(
          {
            targetProjectId: seed.targetProjectId,
            journeyId: seed.journeyId,
            executionConsentId,
            expectedScopeHash: scopeHash,
          },
          client,
        )
        started = await startQualityJourneyExecution({ ...input, executionConsentId }, client)
      }
      if ('consentRequired' in started) throw new Error('Expected an admitted Journey execution.')
      const [cycle] = started.cycles
      if (mode !== 'grouped') {
        expect(cycle.testRuns).toHaveLength(2)
        for (const run of cycle.testRuns) {
          const source = await loadJourneyCapsuleSource(client, run.testRunId)
          expect(source.selection).toHaveLength(1)
          expect(source.identity.nativeTarget).toBe(mode === 'native' ? 'playwright' : undefined)
          expect(source.identity.members).toBeUndefined()
        }
        return
      }
      expect(cycle.testRuns).toHaveLength(1)
      const [{ testRunId, runId }] = cycle.testRuns
      expect(testRunId).toMatch(/^qjgtr_/)
      const source = await loadJourneyCapsuleSource(client, testRunId)
      const expected = [
        { suiteId: 'suite-execution', caseId: 'case-execution' },
        { suiteId: 'suite-execution-2', caseId: 'case-execution-2' },
      ]
      expect(source.selection.map(row => ({ suiteId: row.suite.id, caseId: row.testCase.id }))).toEqual(expected)
      const materializeStart = performance.now()
      const { manifest } = await new RuntimeCapsuleMaterializer(client, root).materializeJourneyPrepared({ testRunId })
      const materializeMs = performance.now() - materializeStart
      expect(manifest.expectedCases).toMatchObject(expected)
      expect(manifest.source).toMatchObject({
        snapshot: {
          journey: {
            executionCycleId: cycle.id,
            preparedCapsuleId: seed.preparedRuntimeCapsuleIds[0],
            preparedCapsuleIds: seed.preparedRuntimeCapsuleIds,
            members: expected.map(({ caseId, suiteId }) => ({ testCaseId: caseId, suiteId })),
          },
        },
      })
      const preflightStart = performance.now()
      const preflight = await new RuntimeCapsulePreflight(client, root).check({
        projectId: seed.targetProjectId,
        validationHash: manifest.validationHash,
        testRunId,
        runId,
      })
      if (process.env.APPRAISE_PERF === '1')
        console.log(
          JSON.stringify({ label: 'grouped', materializeMs, preflightMs: performance.now() - preflightStart }),
        )
      expect(preflight).toMatchObject({ status: 'ready', resolved: { selectedScenarioCount: 2 } })
      const choices = await historicalRunChoices({ targetProjectId: seed.targetProjectId, testRunId }, client)
      expect(choices.map(c => c.testCaseId)).toEqual(expected.map(e => e.caseId))
      const owner = await client.qualityJourneyExecutionTestRun.findUniqueOrThrow({
        where: { testRunId },
        include: { executionCycle: true, testRun: { include: { runtimeCapsule: true, testCases: true } } },
      })
      const rows = owner.testRun.testCases.map(t => ({
        testCaseId: t.testCaseId,
        testRunTestCaseId: t.id,
        reportScenarioId: 'link-' + t.testCaseId,
      }))
      const scenarios = rows.map(t => ({ id: t.reportScenarioId, cucumberId: t.testCaseId }))
      const run = { ...owner.testRun, result: 'FAILED', reports: [{ testCases: rows, features: [{ scenarios }] }] }
      const binding = { ...owner, testRun: run } as unknown as Parameters<typeof groupedEvidence>[1]
      const frozen = { ...owner.executionCycle, testRuns: [binding] } as Parameters<typeof groupedEvidence>[0]
      const report = (failed: boolean) =>
        JSON.stringify([
          {
            tags: [],
            elements: manifest.expectedCases
              .map(({ caseId, suiteId, validationId }, i) => ({
                id: caseId,
                tags: ['@appraise_validation_' + validationId, '@ts_' + suiteId, '@tc_' + caseId].map(name => ({
                  name,
                })),
                steps: [
                  { keyword: 'Given', name: 'search', result: { status: 'passed' } },
                  { keyword: 'After', hidden: true, result: { status: failed && i === 1 ? 'failed' : 'passed' } },
                ],
              }))
              .reverse(),
          },
        ])
      expect(groupedEvidence(frozen, binding, report(true)).scenarios?.map(s => s.result)).toEqual(['PASSED', 'FAILED'])
      expect(groupedEvidence(frozen, binding, report(false)).scenarios?.map(s => s.result)).toEqual([
        'UNKNOWN',
        'UNKNOWN',
      ])
      run.result = 'PASSED'
      expect(groupedEvidence(frozen, binding, report(false)).scenarios?.map(s => s.result)).toEqual([
        'PASSED',
        'PASSED',
      ])
      expect(() => groupedEvidence(frozen, binding, report(true))).toThrow(/passing report/)
      // A correct first case cannot mask an altered link on a later member.
      await expect(
        client.testRunTestCase.updateMany({
          where: { testRunId, testCaseId: expected[1].caseId },
          data: { testSuiteId: expected[0].suiteId },
        }),
      ).rejects.toMatchObject({ code: 'P2003' })
    } finally {
      vi.unstubAllEnvs()
      resetQualityJourneyExecutionRuntimeAdapter()
      await client.$disconnect()
      await fs.rm(workspace, { recursive: true, force: true })
    }
  },
  60_000,
)
