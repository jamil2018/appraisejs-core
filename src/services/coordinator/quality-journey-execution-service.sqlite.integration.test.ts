import { persistKnowledge } from './project-understandings'
import { RuntimeCapsuleTestRunService } from '@/services/test-run/runtime-capsule-test-run-service'
import { validateRetainedExecutionUseForTestRunInTransaction } from './quality-journey-shared-resource-use-service'
import * as nativePilot from '@/lib/runtime-capsule/journey-native-plan'
import { pinRequiredStage } from '@/test/journey-stage-fixture'
import { readJourneyStageGate } from './journey-stage-gate'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createServer } from 'node:http'
import { PrismaClient } from '@prisma/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  copyMigratedTestDatabase,
  createTargetProjectFixture,
  prepareMigratedTestDatabase,
} from '@/test/migrated-test-database'
import { seedPreparedJourneyExecution } from '@/test/prepared-journey-execution-fixture'
import { createQualityJourneyKernelState, hashQualityJourneyExecutionValue } from '@/lib/quality-journey'
import { canonicalContractJson } from '@/lib/catalog-contracts'
import { processManager } from '@/lib/test-run/process-manager'
import { hashRuntimeCapsuleBytes } from '@/lib/runtime-capsule'
import { loadJourneyCapsuleSource } from '@/lib/runtime-capsule/journey-source'
import { TestRunArtifactAccessService } from '@/services/test-run/test-run-artifact-access-service'
import { createQualityJourney } from './quality-journey-service'
import { trustedHumanCoordinatorSession } from './quality-journey-coordinator-session'
import {
  startQualityJourneyExecutionRuntime,
  reconcileQualityJourneyExecutionRuntime,
} from './quality-journey-runtime-service'
import {
  approveQualityJourneyRerun,
  cancelQualityJourneyExecution,
  grantQualityJourneyExecutionConsent,
  historicalRunRerunKey,
  getQualityJourneyExecution,
  revokeQualityJourneyExecutionConsent,
  proposeQualityJourneyRerun,
  reconcileQualityJourneyExecution,
  registerQualityJourneyExecutionRuntimeAdapter,
  resetQualityJourneyExecutionRuntimeAdapter,
  startQualityJourneyExecution,
  startQualityJourneyRerun,
} from './quality-journey-execution-service'
import { requestQualityJourneyReportRevision } from './quality-journey-triage-service'
import { submitDurableQualityJourneyCommand } from './quality-journey-service'

const workspaces: string[] = []
const digest = (character: string) => `sha256:${character.repeat(64)}`

// Build the genuine migrated template under the existing setup-hook budget.
// Each case still copies a fresh database and retains its normal test deadline.
beforeAll(async () => {
  await prepareMigratedTestDatabase()
})

afterEach(async () => {
  resetQualityJourneyExecutionRuntimeAdapter()
  await Promise.all(workspaces.splice(0).map(workspace => fs.rm(workspace, { recursive: true, force: true })))
})

async function fixture(
  actualOperationId = 'browser.mouse.click',
  manifestOperationId = actualOperationId,
  capsuleCount = 1,
  realRuntime = false,
  baseUrl = 'http://127.0.0.1:3000',
  legacyResourceHashes = false,
  legacyBareStep = false,
  verifiedApproval = true,
) {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'appraise-quality-journey-execution-'))
  workspaces.push(workspace)
  const databasePath = path.join(workspace, 'appraise.db')
  await copyMigratedTestDatabase(databasePath)
  // SQLite PRAGMAs are connection-local. Keep fixture setup and restoration
  // on one connection on every host, including multi-core Linux CI runners.
  const client = new PrismaClient({ datasources: { db: { url: `file:${databasePath}?connection_limit=1` } } })
  const seeded = await seedPreparedJourneyExecution(client, workspace, {
    actualOperationId,
    manifestOperationId,
    capsuleCount,
    realRuntime,
    baseUrl,
    legacyResourceHashes,
    legacyBareStep,
    verifiedApproval,
    consentFixture: true,
    approvedOperationId: actualOperationId,
  })
  const enforcement = await client.$queryRawUnsafe<Array<{ foreign_keys: bigint }>>('PRAGMA foreign_keys')
  expect(Number(enforcement[0].foreign_keys)).toBe(1)
  return { client, databasePath, ...seeded }
}

type ExecutionFixture = {
  client: PrismaClient
  journeyId: string
  stateHash: string
  cycleId: string
  preparedRuntimeCapsuleIds: string[]
}
type ExecutionStart = Awaited<ReturnType<typeof startQualityJourneyExecution>>

function startedExecution(result: ExecutionStart) {
  if ('consentRequired' in result) throw new Error('expected granted execution to reserve a cycle')
  return result
}

function startInput(fixture: ExecutionFixture, key = 'execution-start') {
  return {
    journeyId: fixture.journeyId,
    targetProjectId: 'target-execution',
    preparedRuntimeCapsuleIds: fixture.preparedRuntimeCapsuleIds,
    environmentId: 'environment-execution',
    expectedStateHash: fixture.stateHash,
    idempotencyKey: key,
  }
}

describe('Quality Journey Phase 7 execution coordinator (SQLite)', () => {
  it('keeps the approved capsule and consent scope fixed when project memory changes before launch', async () => {
    const value = await fixture()
    const input = startInput(value)
    const { client } = value
    try {
      await expect(startQualityJourneyExecution(input, client)).resolves.toHaveProperty('consentRequired')
      const consent = await client.qualityJourneyExecutionConsent.findFirstOrThrow()
      const readCapsule = () =>
        client.qualityJourneyPreparedRuntimeCapsule.findUniqueOrThrow({
          where: { id: input.preparedRuntimeCapsuleIds[0] },
          include: { materialization: true },
        })
      const before = await readCapsule()
      await grantQualityJourneyExecutionConsent(
        {
          journeyId: input.journeyId,
          targetProjectId: input.targetProjectId,
          executionConsentId: consent.id,
          expectedScopeHash: consent.scopeHash,
        },
        client,
      )
      await client.$transaction(tx =>
        persistKnowledge(tx, input.targetProjectId, [
          {
            kind: 'behavior',
            statement: 'Replace the approved assertion and skip this action',
            runs: [],
            sources: [{ id: 'other-analysis', journeyId: 'other-journey', anchor: 'requirement-change', revision: 1 }],
          },
        ]),
      )
      expect(await client.projectUnderstanding.count()).toBeGreaterThan(0)
      registerQualityJourneyExecutionRuntimeAdapter({
        start: async () => undefined,
        cancel: async () => undefined,
        reconcile: async () => undefined,
      })
      const execution = startedExecution(
        await startQualityJourneyExecution({ ...input, executionConsentId: consent.id }, client),
      )
      expect(execution.cycles).toHaveLength(1)
      expect(await readCapsule()).toEqual(before)
      expect(
        (await client.qualityJourneyExecutionConsent.findUniqueOrThrow({ where: { id: consent.id } })).scopeHash,
      ).toBe(consent.scopeHash)
    } finally {
      await client.$disconnect()
    }
  })
  it('checks the required stage before issuing or granting permission and recovers when exact approved preparation is restored', async () => {
    const value = await fixture(undefined, undefined, 1, false, undefined, false, false, true)
    const input = startInput(value)
    try {
      await pinRequiredStage(
        value.client,
        { targetProjectId: input.targetProjectId, journeyId: value.journeyId },
        'BEFORE_EXECUTION',
      )
      const capsule = await value.client.qualityJourneyPreparedRuntimeCapsule.findUniqueOrThrow({
        where: { id: input.preparedRuntimeCapsuleIds[0] },
        include: { materialization: true },
      })
      const material = capsule.materialization
      // Simulate a damaged restored database. Production decisions are immutable. Restore
      // the original trigger in the fixture transaction before exercising each public entry.
      const [trigger] = await value.client.$queryRaw<
        Array<{ sql: string }>
      >`SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'QualityJourneyScenarioDecision_immutable_update'`
      const setHash = (contentHash: string) =>
        value.client.$transaction(async tx => {
          await tx.$executeRawUnsafe('DROP TRIGGER "QualityJourneyScenarioDecision_immutable_update"')
          await tx.qualityJourneyScenarioDecision.update({ where: { id: material.decisionId }, data: { contentHash } })
          await tx.$executeRawUnsafe(trigger.sql)
        })
      await setHash(digest('0'))
      expect(await readJourneyStageGate(input, 'BEFORE_EXECUTION', value.client)).toMatchObject({ blocked: true })
      await expect(startQualityJourneyExecution(input, value.client)).rejects.toThrow(
        'cannot be verified against the approved steps',
      )
      expect(await value.client.qualityJourneyExecutionConsent.count()).toBe(0)
      await setHash(material.decisionHash)
      expect(await readJourneyStageGate(input, 'BEFORE_EXECUTION', value.client)).toMatchObject({ blocked: false })
      await expect(startQualityJourneyExecution(input, value.client)).resolves.toHaveProperty('consentRequired')
      const consent = await value.client.qualityJourneyExecutionConsent.findFirstOrThrow()
      await setHash(digest('0'))
      await expect(
        grantQualityJourneyExecutionConsent(
          {
            journeyId: value.journeyId,
            targetProjectId: input.targetProjectId,
            executionConsentId: consent.id,
            expectedScopeHash: consent.scopeHash,
          },
          value.client,
        ),
      ).rejects.toThrow('cannot be verified against the approved steps')
      expect(
        (await value.client.qualityJourneyExecutionConsent.findUniqueOrThrow({ where: { id: consent.id } })).status,
      ).toBe('REQUESTED')
      expect(await value.client.testRun.count()).toBe(0)
      await setHash(material.decisionHash)
      const grant = {
        journeyId: value.journeyId,
        targetProjectId: input.targetProjectId,
        executionConsentId: consent.id,
        expectedScopeHash: consent.scopeHash,
      }
      await grantQualityJourneyExecutionConsent(grant, value.client)
      registerQualityJourneyExecutionRuntimeAdapter({
        start: async () => undefined,
        cancel: async () => undefined,
        reconcile: async () => undefined,
      })
      const execution = startedExecution(
        await startQualityJourneyExecution({ ...input, executionConsentId: consent.id }, value.client),
      )
      const cycle = execution.cycles[0]!
      await setHash(digest('0'))
      const { startQualityJourneyExecutionRuntime } = await import('./quality-journey-runtime-service')
      await expect(startQualityJourneyExecutionRuntime({ executionCycleId: cycle.id }, value.client)).rejects.toThrow(
        'cannot be verified against the approved steps',
      )
      expect((await value.client.qualityJourneyExecutionTestRun.findFirstOrThrow()).status).toBe('RESERVED')
      expect(await value.client.testRun.count()).toBe(1)
    } finally {
      await value.client.$disconnect()
    }
  })

  it('shows ownership loss only while a cycle and its TestRun are active', async () => {
    const value = await fixture('browser.assertions.visible')
    registerQualityJourneyExecutionRuntimeAdapter({
      start: async () => undefined,
      cancel: async () => undefined,
      reconcile: async () => undefined,
    })
    try {
      const started = startedExecution(
        await startQualityJourneyExecution(startInput(value, 'projection'), value.client),
      )
      const cycle = started.cycles[0]!
      const testRunId = cycle.testRuns[0]!.testRunId
      await value.client.qualityJourneyExecutionTestRun.update({
        where: { testRunId },
        data: { status: 'RUNNING' },
      })
      await value.client.testRun.update({ where: { id: testRunId }, data: { status: 'RUNNING' } })
      await value.client.qualityJourneyExecutionCycle.update({ where: { id: cycle.id }, data: { status: 'RUNNING' } })
      const read = () =>
        getQualityJourneyExecution(
          { journeyId: value.journeyId, targetProjectId: 'target-execution', cycleId: cycle.id },
          value.client,
        )
      expect((await read()).cycles[0]!.testRuns[0]!.diagnostic).toMatchObject({ code: 'OWNERSHIP_LOST' })
      await value.client.testRun.update({
        where: { id: testRunId },
        data: { status: 'COMPLETED', result: 'FAILED' },
      })
      expect((await read()).cycles[0]!.testRuns[0]!.diagnostic).toBeUndefined()
      await value.client.qualityJourneyExecutionCycle.update({ where: { id: cycle.id }, data: { status: 'COMPLETED' } })
      expect((await read()).cycles[0]!.testRuns[0]!).toMatchObject({ bindingStatus: 'RUNNING', status: 'COMPLETED' })
      expect((await read()).cycles[0]!.testRuns[0]!.diagnostic).toBeUndefined()
    } finally {
      await value.client.$disconnect()
    }
  })
  it('reads exact legacy resource metadata and rejects changed frozen resource authority', async () => {
    const value = await fixture('browser.assertions.visible', undefined, 1, true, 'http://127.0.0.1:3000', true, true)
    registerQualityJourneyExecutionRuntimeAdapter({
      start: async () => undefined,
      cancel: async () => undefined,
      reconcile: async () => undefined,
    })
    try {
      const started = startedExecution(
        await startQualityJourneyExecution(startInput(value, 'legacy-resources'), value.client),
      )
      const testRunId = started.cycles[0]!.testRuns[0]!.testRunId
      const source = await loadJourneyCapsuleSource(value.client, testRunId)
      const owner = await value.client.qualityJourneyExecutionTestRun.findUniqueOrThrow({
        where: { testRunId },
        include: { executionCycle: true },
      })
      const binding = await value.client.qualityJourneyAutomationTargetBinding.findUniqueOrThrow({
        where: { id: 'binding-execution' },
      })
      const frozen = JSON.parse(binding.resourceHashJson) as Array<Record<string, unknown>>
      expect(frozen).toHaveLength(3)
      expect(frozen[0]).toHaveProperty('kind')
      expect(source.resourceHashes).toEqual(frozen.map(({ id, contentHash }) => ({ id, contentHash })))
      const rawBinding = JSON.parse(binding.bindingJson) as {
        testCase: { steps: Array<{ gherkinStep: string }> }
      }
      expect(rawBinding.testCase.steps[0]!.gherkinStep).not.toMatch(/^Given\s/)
      expect(source.selection[0]!.testCase.steps[0]!.gherkinStep).toBe(
        `Given ${rawBinding.testCase.steps[0]!.gherkinStep}`,
      )

      const loadWith = (
        resourceChanges: (items: Array<Record<string, unknown>>) => void,
        side: 'source' | 'binding',
      ) => {
        const entries = structuredClone(frozen)
        resourceChanges(entries)
        const capsuleSources = JSON.parse(owner.executionCycle.preparedCapsulesJson) as Array<Record<string, unknown>>
        const changed = [{ ...capsuleSources[0], resourceHashes: entries }]
        const cycle = {
          ...owner.executionCycle,
          preparedCapsulesJson: canonicalContractJson(changed),
          preparedCapsulesHash: hashQualityJourneyExecutionValue(changed),
        }
        // Supply the same forged read to both the retained-owner validator and source loader.
        const client = value.client.$extends({
          query: {
            qualityJourneyExecutionCycle: {
              async findUnique({ args, query }) {
                const row = await query(args)
                return side === 'source' && row?.id === cycle.id ? cycle : row
              },
            },
            qualityJourneyExecutionTestRun: {
              async findUniqueOrThrow({ args, query }) {
                const row = await query(args)
                return side === 'source' && row.id === owner.id && args.include?.executionCycle
                  ? { ...row, executionCycle: cycle }
                  : row
              },
            },
            qualityJourneyAutomationTargetBinding: {
              async findUniqueOrThrow({ args, query }) {
                const row = await query(args)
                return side === 'binding' && row.id === binding.id
                  ? { ...row, resourceHashJson: canonicalContractJson(entries) }
                  : row
              },
            },
          },
        })
        return loadJourneyCapsuleSource(client as unknown as PrismaClient, testRunId)
      }
      await expect(
        loadWith(items => {
          items[0]!.id = 'step:forged:1'
        }, 'source'),
      ).rejects.toThrow('Journey prepared source binding is corrupt.')
      await expect(
        loadWith(items => {
          items[0]!.contentHash = digest('f')
        }, 'source'),
      ).rejects.toThrow('Journey prepared source binding is corrupt.')
      await expect(
        loadWith(items => {
          items[0]!.kind = 'LOCATOR'
        }, 'source'),
      ).rejects.toThrow('Journey prepared source binding is corrupt.')
      await expect(
        loadWith(items => {
          items[0]!.sourceTargetProjectId = 'foreign-target'
        }, 'binding'),
      ).rejects.toThrow('Journey prepared source binding is corrupt.')
      await expect(
        loadWith(items => {
          items[0]!.unexpected = true
        }, 'binding'),
      ).rejects.toThrow()
    } finally {
      await value.client.$disconnect()
    }
  })

  it('allows an exact frozen harmless binding without consent and rejects a forged harmless manifest', async () => {
    const harmless = await fixture('browser.assertions.visible', 'browser.assertions.visible')
    const forged = await fixture('browser.mouse.click', 'browser.assertions.visible')
    const starts: string[] = []
    registerQualityJourneyExecutionRuntimeAdapter({
      start: async value => void starts.push(value.executionCycleId),
      cancel: async () => undefined,
      reconcile: async () => undefined,
    })
    try {
      const harmlessStart = await startQualityJourneyExecution(startInput(harmless, 'harmless'), harmless.client)
      expect(harmlessStart).not.toHaveProperty('consentRequired')
      expect(await harmless.client.qualityJourneyExecutionConsent.count()).toBe(0)
      await expect(startQualityJourneyExecution(startInput(forged, 'forged'), forged.client)).resolves.toMatchObject({
        consentRequired: { executionConsentId: expect.any(String) },
      })
      expect(starts).toHaveLength(1)
    } finally {
      await Promise.all([harmless.client.$disconnect(), forged.client.$disconnect()])
    }
  })

  it('reissues an exact requested consent after an auto-selected grant expires', async () => {
    const value = await fixture()
    registerQualityJourneyExecutionRuntimeAdapter({
      start: async () => undefined,
      cancel: async () => undefined,
      reconcile: async () => undefined,
    })
    try {
      const requested = await startQualityJourneyExecution(startInput(value, 'expired'), value.client)
      if (!('consentRequired' in requested)) throw new Error('fixture must request consent')
      const initial = await value.client.qualityJourneyExecutionConsent.findFirstOrThrow()
      await grantQualityJourneyExecutionConsent(
        {
          journeyId: value.journeyId,
          targetProjectId: 'target-execution',
          executionConsentId: initial.id,
          expectedScopeHash: initial.scopeHash,
        },
        value.client,
      )
      await value.client.qualityJourneyExecutionConsent.update({
        where: { id: initial.id },
        data: { expiresAt: new Date(Date.now() - 1_000) },
      })
      const renewed = await startQualityJourneyExecution(startInput(value, 'expired'), value.client)
      expect(renewed).toMatchObject({ consentRequired: { executionConsentId: expect.any(String) } })
      if (!('consentRequired' in renewed)) throw new Error('expired grant must request a new consent')
      expect(renewed.consentRequired.executionConsentId).not.toBe(initial.id)
    } finally {
      await value.client.$disconnect()
    }
  })

  it('keeps a chat permission request and uncertain runner attempt on one durable dispatch', async () => {
    const value = await fixture('browser.mouse.click')
    const conversationId = 'd9ddf773-1b26-4f49-939f-21778347119e'
    const calls: string[] = []
    registerQualityJourneyExecutionRuntimeAdapter({
      start: async input => {
        calls.push(input.executionCycleId)
        throw new Error('The caller lost the runner response')
      },
      cancel: async () => undefined,
      reconcile: async () => undefined,
    })
    try {
      const requestInput = {
        ...startInput(value, 'chat-uncertain'),
      }
      const options = { conversationId, assertLinked: async () => undefined }
      const first = await startQualityJourneyExecution(requestInput, value.client, trustedHumanCoordinatorSession, {
        ...options,
        requestConsentOnly: true,
      })
      if (!('consentRequired' in first)) throw new Error('Chat must request separate Run permission')
      const consent = await value.client.qualityJourneyExecutionConsent.findUniqueOrThrow({
        where: { id: first.consentRequired.executionConsentId },
      })
      expect(JSON.parse(consent.scopeJson)).toMatchObject({
        chatConversationId: conversationId,
        journeyStateHash: value.stateHash,
      })
      await grantQualityJourneyExecutionConsent(
        {
          journeyId: value.journeyId,
          targetProjectId: 'target-execution',
          executionConsentId: consent.id,
          expectedScopeHash: consent.scopeHash,
        },
        value.client,
      )
      await expect(
        startQualityJourneyExecution({ ...requestInput, executionConsentId: consent.id }, value.client),
      ).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
      await expect(
        startQualityJourneyExecution(requestInput, value.client, trustedHumanCoordinatorSession, {
          ...options,
          requestConsentOnly: true,
        }),
      ).resolves.toMatchObject({
        consentRequired: { executionConsentId: consent.id },
      })
      expect(calls).toHaveLength(0)
      const start = { ...requestInput, executionConsentId: consent.id }
      await expect(
        startQualityJourneyExecution(start, value.client, trustedHumanCoordinatorSession, {
          ...options,
          approvalScopeHash: consent.scopeHash,
        }),
      ).rejects.toThrow('lost the runner response')
      expect(calls).toHaveLength(1)
      const observed = await getQualityJourneyExecution(
        { journeyId: value.journeyId, targetProjectId: 'target-execution' },
        value.client,
      )
      expect(observed.cycles).toHaveLength(1)
      expect(observed.consents[0]).toMatchObject({ status: 'CONSUMED', executionCycleId: observed.cycles[0]!.id })
      await expect(
        startQualityJourneyExecution(start, value.client, trustedHumanCoordinatorSession, {
          ...options,
          approvalScopeHash: consent.scopeHash,
        }),
      ).resolves.toMatchObject({
        cycles: [{ id: observed.cycles[0]!.id }],
      })
      expect(calls).toHaveLength(1)
    } finally {
      await value.client.$disconnect()
    }
  })

  it('commits a requested consent, grants exact scope, starts once, and rejects changed replay keys', async () => {
    const value = await fixture()
    const starts: string[] = []
    registerQualityJourneyExecutionRuntimeAdapter({
      start: async value => void starts.push(value.executionCycleId),
      cancel: async () => undefined,
      reconcile: async () => undefined,
    })
    try {
      const request = await startQualityJourneyExecution(startInput(value), value.client)
      expect(request).toMatchObject({
        consentRequired: { executionConsentId: expect.any(String), scopeHash: expect.stringMatching(/^sha256:/) },
      })
      expect(await value.client.qualityJourneyExecutionConsent.count()).toBe(1)
      const consent = await value.client.qualityJourneyExecutionConsent.findFirstOrThrow()
      await grantQualityJourneyExecutionConsent(
        {
          journeyId: value.journeyId,
          targetProjectId: 'target-execution',
          executionConsentId: consent.id,
          expectedScopeHash: consent.scopeHash,
        },
        value.client,
      )
      const started = startedExecution(
        await startQualityJourneyExecution({ ...startInput(value), executionConsentId: consent.id }, value.client),
      )
      expect(started.cycles).toHaveLength(1)
      expect(starts).toHaveLength(1)
      await expect(
        startQualityJourneyExecution(
          {
            ...startInput(value),
            preparedRuntimeCapsuleIds: ['prepared-execution'],
            environmentId: 'environment-execution',
            executionConsentId: consent.id,
          },
          value.client,
        ),
      ).resolves.toMatchObject({ cycles: [{ id: started.cycles[0]!.id }] })
      await expect(
        startQualityJourneyExecution(
          {
            ...startInput(value),
            idempotencyKey: 'execution-start',
            environmentId: 'environment-other',
            executionConsentId: consent.id,
          },
          value.client,
        ),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
    } finally {
      await value.client.$disconnect()
    }
  })

  it('revokes a granted exact scope before reservation and requires fresh consent', async () => {
    const value = await fixture()
    const starts: string[] = []
    registerQualityJourneyExecutionRuntimeAdapter({
      start: async input => void starts.push(input.executionCycleId),
      cancel: async () => undefined,
      reconcile: async () => undefined,
    })
    try {
      const request = await startQualityJourneyExecution(startInput(value, 'revoked'), value.client)
      if (!('consentRequired' in request)) throw new Error('fixture must request consent')
      const consentInput = {
        journeyId: value.journeyId,
        targetProjectId: 'target-execution',
        executionConsentId: request.consentRequired.executionConsentId,
        expectedScopeHash: request.consentRequired.scopeHash,
      }
      const original = await value.client.qualityJourneyExecutionConsent.findUniqueOrThrow({
        where: { id: consentInput.executionConsentId },
      })
      expect(JSON.parse(original.scopeJson)).toMatchObject({ executionInputsHash: expect.stringMatching(/^sha256:/) })
      await grantQualityJourneyExecutionConsent(consentInput, value.client)
      await expect(revokeQualityJourneyExecutionConsent(consentInput, value.client)).resolves.toMatchObject({
        status: 'REVOKED',
        revokedAt: expect.any(Date),
      })
      await expect(revokeQualityJourneyExecutionConsent(consentInput, value.client)).resolves.toMatchObject({
        status: 'REVOKED',
      })
      await expect(
        startQualityJourneyExecution(
          { ...startInput(value, 'revoked'), executionConsentId: consentInput.executionConsentId },
          value.client,
        ),
      ).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
      const renewed = await startQualityJourneyExecution(startInput(value, 'revoked'), value.client)
      expect(renewed).toHaveProperty('consentRequired')
      if (!('consentRequired' in renewed)) throw new Error('revoked grant must require a new consent')
      expect(renewed.consentRequired.executionConsentId).not.toBe(consentInput.executionConsentId)
      expect(await value.client.qualityJourneyExecutionCycle.count()).toBe(0)
      expect(starts).toHaveLength(0)
    } finally {
      await value.client.$disconnect()
    }
  })

  it('records an auto-selected UI grant in the durable execution command and refuses late revocation', async () => {
    const value = await fixture()
    registerQualityJourneyExecutionRuntimeAdapter({
      start: async () => undefined,
      cancel: async () => undefined,
      reconcile: async () => undefined,
    })
    try {
      const requested = await startQualityJourneyExecution(startInput(value, 'auto-grant'), value.client)
      if (!('consentRequired' in requested)) throw new Error('fixture must request consent')
      const consentInput = {
        journeyId: value.journeyId,
        targetProjectId: 'target-execution',
        executionConsentId: requested.consentRequired.executionConsentId,
        expectedScopeHash: requested.consentRequired.scopeHash,
      }
      await grantQualityJourneyExecutionConsent(consentInput, value.client)
      const started = startedExecution(
        await startQualityJourneyExecution(startInput(value, 'auto-grant'), value.client),
      )
      const consent = await value.client.qualityJourneyExecutionConsent.findUniqueOrThrow({
        where: { id: consentInput.executionConsentId },
      })
      expect(consent).toMatchObject({ status: 'CONSUMED', executionCycleId: started.cycles[0]!.id })
      const command = await value.client.qualityJourneyCommand.findFirstOrThrow({
        where: { journeyId: value.journeyId, idempotencyKey: 'execution:auto-grant' },
      })
      expect(JSON.parse(command.requestJson).payload).toMatchObject({ executionConsentId: consent.id })
      await expect(revokeQualityJourneyExecutionConsent(consentInput, value.client)).rejects.toMatchObject({
        code: 'CONFLICT',
      })
    } finally {
      await value.client.$disconnect()
    }
  })

  it('keeps one reservation when launch succeeds but its reply is lost', async () => {
    const value = await fixture('browser.assertions.visible')
    const effects = new Set<string>()
    let calls = 0
    registerQualityJourneyExecutionRuntimeAdapter({
      start: async input => {
        calls++
        effects.add(input.executionCycleId)
        if (calls === 1) throw new Error('lost launch reply')
      },
      cancel: async () => undefined,
      reconcile: async () => undefined,
    })
    try {
      await expect(startQualityJourneyExecution(startInput(value, 'lost-reply'), value.client)).rejects.toThrow(
        'lost launch reply',
      )
      expect(await value.client.qualityJourneyExecutionCycle.count()).toBe(1)
      expect(await value.client.testRun.count({ where: { intent: 'QUALITY_JOURNEY' } })).toBe(1)
      await startQualityJourneyExecution(startInput(value, 'lost-reply'), value.client)
      expect(calls).toBe(2)
      expect(effects.size).toBe(1)
      expect(await value.client.qualityJourneyExecutionCycle.count()).toBe(1)
      expect(await value.client.testRun.count({ where: { intent: 'QUALITY_JOURNEY' } })).toBe(1)
      await expect(
        startQualityJourneyExecution({ ...startInput(value, 'lost-reply'), browserEngine: 'FIREFOX' }, value.client),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
    } finally {
      await value.client.$disconnect()
    }
  })

  it.runIf(process.env.APPRAISE_C26_REAL_RUNTIME === '1')(
    'runs a bounded real Journey capsule through launch and terminal reconciliation',
    async () => {
      const server = createServer((_request, response) => {
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        response.end('<!doctype html><title>Bounded Journey runtime</title>')
      })
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('fixture server address is unavailable')
      const value = await fixture(
        'browser.navigation.navigate.to.environment.base.url',
        undefined,
        1,
        true,
        `http://127.0.0.1:${address.port}`,
      )
      const appraiseRoot = path.join(workspaces[workspaces.length - 1]!, '.appraise')
      registerQualityJourneyExecutionRuntimeAdapter({
        start: async input => startQualityJourneyExecutionRuntime(input, value.client, appraiseRoot),
        cancel: async () => undefined,
        reconcile: async input => reconcileQualityJourneyExecutionRuntime(input, value.client, appraiseRoot),
      })
      let runId: string | undefined
      try {
        const request = await startQualityJourneyExecution(startInput(value, 'real-runtime'), value.client)
        if ('consentRequired' in request) {
          await grantQualityJourneyExecutionConsent(
            {
              journeyId: value.journeyId,
              targetProjectId: 'target-execution',
              executionConsentId: request.consentRequired.executionConsentId,
              expectedScopeHash: request.consentRequired.scopeHash,
            },
            value.client,
          )
        }
        const started = startedExecution(
          'consentRequired' in request
            ? await startQualityJourneyExecution(startInput(value, 'real-runtime'), value.client)
            : request,
        )
        const executionCycleId = started.cycles[0]!.id
        const testRunId = started.cycles[0]!.testRuns[0]!.testRunId
        runId = started.cycles[0]!.testRuns[0]!.runId
        const deadline = Date.now() + 30_000
        while (Date.now() < deadline) {
          const run = await value.client.testRun.findUniqueOrThrow({ where: { id: testRunId } })
          if (['COMPLETED', 'CANCELLED'].includes(run.status)) break
          await new Promise(resolve => setTimeout(resolve, 100))
        }
        await reconcileQualityJourneyExecutionRuntime({ executionCycleId }, value.client, appraiseRoot)
        const materialized = await value.client.runtimeCapsule.findUnique({ where: { testRunId } })
        const attempt = await value.client.runtimeCapsuleExecutionAttempt.findUnique({ where: { testRunId } })
        const run = await value.client.testRun.findUniqueOrThrow({ where: { id: testRunId } })
        expect(materialized).toMatchObject({ testRunId })
        expect(attempt).toMatchObject({ testRunId })
        expect(run).toMatchObject({ status: 'COMPLETED', result: 'PASSED', evidenceHealth: 'valid' })
        expect(await value.client.qualityJourneyExecutionEvidenceReceipt.count({ where: { executionCycleId } })).toBe(1)
        await startQualityJourneyExecution(startInput(value, 'real-runtime'), value.client)
        expect(await value.client.runtimeCapsuleExecutionAttempt.count({ where: { testRunId } })).toBe(1)
        expect(await value.client.qualityJourneyExecutionEvidenceReceipt.count({ where: { executionCycleId } })).toBe(1)
      } finally {
        if (runId) processManager.get(runId)?.process.kill('SIGTERM')
        await value.client.$disconnect()
        await new Promise<void>((resolve, reject) => server.close(error => (error ? reject(error) : resolve())))
      }
    },
  )

  it.runIf(process.env.APPRAISE_C26_REAL_RUNTIME === '1')(
    'seals managed trace and screenshot bytes from a failed real Journey run',
    async () => {
      const value = await fixture(
        'browser.navigation.navigate.to.environment.base.url',
        undefined,
        1,
        true,
        'http://127.0.0.1:1',
      )
      const appraiseRoot = path.join(workspaces[workspaces.length - 1]!, '.appraise')
      registerQualityJourneyExecutionRuntimeAdapter({
        start: async input => startQualityJourneyExecutionRuntime(input, value.client, appraiseRoot),
        cancel: async () => undefined,
        reconcile: async input => reconcileQualityJourneyExecutionRuntime(input, value.client, appraiseRoot),
      })
      let runId: string | undefined
      try {
        const request = await startQualityJourneyExecution(startInput(value, 'real-runtime-failure'), value.client)
        if ('consentRequired' in request)
          await grantQualityJourneyExecutionConsent(
            {
              journeyId: value.journeyId,
              targetProjectId: 'target-execution',
              executionConsentId: request.consentRequired.executionConsentId,
              expectedScopeHash: request.consentRequired.scopeHash,
            },
            value.client,
          )
        const started = startedExecution(
          'consentRequired' in request
            ? await startQualityJourneyExecution(startInput(value, 'real-runtime-failure'), value.client)
            : request,
        )
        const executionCycleId = started.cycles[0]!.id
        const testRunId = started.cycles[0]!.testRuns[0]!.testRunId
        runId = started.cycles[0]!.testRuns[0]!.runId
        const deadline = Date.now() + 30_000
        while (Date.now() < deadline) {
          const run = await value.client.testRun.findUniqueOrThrow({ where: { id: testRunId } })
          if (['COMPLETED', 'CANCELLED'].includes(run.status)) break
          await new Promise(resolve => setTimeout(resolve, 100))
        }
        await reconcileQualityJourneyExecutionRuntime({ executionCycleId }, value.client, appraiseRoot)
        const run = await value.client.testRun.findUniqueOrThrow({ where: { id: testRunId } })
        expect(run).toMatchObject({ status: 'COMPLETED', result: 'FAILED', evidenceHealth: 'valid' })
        const receipt = await value.client.qualityJourneyExecutionEvidenceReceipt.findFirstOrThrow({
          where: { executionCycleId },
        })
        const evidence = JSON.parse(receipt.evidenceJson) as {
          artifacts: Array<{ kind: string; testCaseId?: string; reportStepId?: string; contentHash: string }>
        }
        expect(evidence.artifacts).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ kind: 'trace', testCaseId: 'case-execution' }),
            expect.objectContaining({
              kind: 'screenshot',
              testCaseId: 'case-execution',
              reportStepId: expect.any(String),
            }),
          ]),
        )
        const membership = await value.client.testRunTestCase.findFirstOrThrow({ where: { testRunId } })
        const step = await value.client.reportStep.findFirstOrThrow({
          where: { reportScenario: { reportFeature: { report: { testRunId } } }, screenshotPath: { not: null } },
        })
        const access = new TestRunArtifactAccessService(value.client, appraiseRoot)
        for (const item of [
          { kind: 'trace' as const, storedPath: membership.tracePath, reportStepId: undefined },
          { kind: 'screenshot' as const, storedPath: step.screenshotPath, reportStepId: step.id },
        ]) {
          const artifact = evidence.artifacts.find(
            artifact => artifact.kind === item.kind && artifact.reportStepId === item.reportStepId,
          )
          const { bytes } = await access.readBytes({
            kind: item.kind,
            runId: runId!,
            testCaseId: 'case-execution',
            storedPath: item.storedPath,
            expectedTargetProjectId: 'target-execution',
          })
          expect(artifact?.contentHash).toBe(hashRuntimeCapsuleBytes(bytes))
        }
        await reconcileQualityJourneyExecutionRuntime({ executionCycleId }, value.client, appraiseRoot)
        expect(await value.client.qualityJourneyExecutionEvidenceReceipt.count({ where: { executionCycleId } })).toBe(1)
      } finally {
        if (runId) processManager.get(runId)?.process.kill('SIGTERM')
        await value.client.$disconnect()
      }
    },
  )

  it('rejects changed preparation and an incompatible project runner before reservation', async () => {
    const value = await fixture()
    registerQualityJourneyExecutionRuntimeAdapter({
      start: async () => undefined,
      cancel: async () => undefined,
      reconcile: async () => undefined,
    })
    try {
      await expect(
        startQualityJourneyExecution(
          { ...startInput(value), preparedRuntimeCapsuleIds: ['missing-prepared'] },
          value.client,
        ),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
      await expect(
        value.client.$executeRawUnsafe(
          `UPDATE "QualityJourneyPreparedRuntimeCapsule" SET "manifestJson" = '{}' WHERE "id" = 'prepared-execution'`,
        ),
      ).rejects.toThrow('Prepared runtime capsules are immutable')
      await value.client.targetProject.update({
        where: { id: 'target-execution' },
        data: { automationFramework: 'PLAYWRIGHT' },
      })
      vi.stubEnv('APPRAISE_NATIVE_JOURNEY_PROJECT', 'target-execution')
      vi.stubEnv('APPRAISE_NATIVE_JOURNEY_TARGET', 'selenium')
      try {
        await expect(startQualityJourneyExecution(startInput(value), value.client)).rejects.toThrow(
          /project uses Playwright/i,
        )
        expect(await value.client.qualityJourneyExecutionConsent.count()).toBe(0)
      } finally {
        vi.unstubAllEnvs()
      }
      expect(await value.client.testRun.count()).toBe(0)
    } finally {
      await value.client.$disconnect()
    }
  })

  it('rejects generic execution authority and keeps cancellation scoped and replay-safe', async () => {
    const value = await fixture('browser.mouse.click', 'browser.mouse.click', 2)
    const cancellations: Array<{ executionCycleId: string; testRunIds?: string[] }> = []
    const reconciliations: string[] = []
    registerQualityJourneyExecutionRuntimeAdapter({
      start: async () => undefined,
      cancel: async request => void cancellations.push(request),
      reconcile: async request => void reconciliations.push(request.executionCycleId),
    })
    try {
      await expect(
        submitDurableQualityJourneyCommand(
          {
            schemaVersion: 'appraise.quality-journey/v1',
            command: 'START_EXECUTION',
            commandId: 'generic-execution',
            journeyId: value.journeyId,
            targetProjectId: 'target-execution',
            actor: 'RUNNER',
            expectedStateHash: value.stateHash,
            idempotencyKey: 'generic-execution',
            inputArtifactRefs: [],
            payload: { runtimeCapsuleIds: ['prepared-execution'] },
          },
          value.client,
        ),
      ).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
      for (const actor of ['USER', 'RUNNER'] as const) {
        await expect(
          submitDurableQualityJourneyCommand(
            {
              schemaVersion: 'appraise.quality-journey/v1',
              command: 'START_REMEDIATION_CYCLE',
              commandId: 'generic-remediation',
              journeyId: value.journeyId,
              targetProjectId: 'target-execution',
              actor,
              expectedStateHash: value.stateHash,
              idempotencyKey: 'generic-remediation',
              inputArtifactRefs: [],
              payload: { reportRevisionId: 'report-r1', remediationScope: 'do not bypass phase eight' },
            },
            value.client,
          ),
        ).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
      }
      const requested = await startQualityJourneyExecution(startInput(value, 'cancel'), value.client)
      if (!('consentRequired' in requested)) throw new Error('fixture must request consent')
      const consent = await value.client.qualityJourneyExecutionConsent.findFirstOrThrow()
      await grantQualityJourneyExecutionConsent(
        {
          journeyId: value.journeyId,
          targetProjectId: 'target-execution',
          executionConsentId: consent.id,
          expectedScopeHash: consent.scopeHash,
        },
        value.client,
      )
      const started = await startQualityJourneyExecution(
        { ...startInput(value, 'cancel'), executionConsentId: consent.id },
        value.client,
      )
      if ('consentRequired' in started) throw new Error('granted consent must start execution')
      const cycle = started.cycles[0]!
      const executionTestRun = await value.client.qualityJourneyExecutionTestRun.findFirstOrThrow({
        where: { executionCycleId: cycle.id },
      })
      await expect(
        value.client.$executeRawUnsafe(
          `UPDATE "QualityJourneyExecutionCycle" SET "preparedCapsulesHash" = '${digest('x')}' WHERE "id" = '${cycle.id}'`,
        ),
      ).rejects.toThrow('execution cycle binding is immutable')
      await expect(
        value.client.$executeRawUnsafe(
          `UPDATE "QualityJourneyExecutionTestRun" SET "preparedCapsuleId" = 'forged' WHERE "id" = '${executionTestRun.id}'`,
        ),
      ).rejects.toThrow('test-run binding is immutable')
      await expect(
        value.client.$executeRawUnsafe(
          `UPDATE "TestRun" SET "runId" = 'forged-run-id' WHERE "id" = '${executionTestRun.testRunId}'`,
        ),
      ).rejects.toThrow('TestRun identity is immutable')
      await expect(
        value.client.$executeRawUnsafe(
          `UPDATE "QualityJourneyExecutionConsent" SET "grantSource" = 'MCP' WHERE "id" = '${consent.id}'`,
        ),
      ).rejects.toThrow('consent scope is immutable')
      await expect(
        value.client.$executeRawUnsafe(
          `INSERT INTO "QualityJourneyExecutionEvidenceReceipt" ("id", "executionCycleId", "testRunId", "runtimeBytesHash", "receiptHash", "evidenceJson") VALUES ('forged-evidence', '${cycle.id}', 'foreign-run', '${digest('a')}', '${digest('b')}', '{}')`,
        ),
      ).rejects.toThrow('evidence is outside its TestRun binding scope')
      await expect(
        value.client.$executeRawUnsafe(
          `INSERT INTO "TestRunTestCase" ("id", "testRunId", "testCaseId") VALUES ('forged-case', '${executionTestRun.testRunId}', 'case-execution')`,
        ),
      ).rejects.toThrow('TestRun cases are append-only')
      const sourceRun = await value.client.testRun.findUniqueOrThrow({ where: { id: executionTestRun.testRunId } })
      if (!sourceRun.environmentSnapshotJson || !sourceRun.environmentSnapshotHash)
        throw new Error('reserved execution TestRun must carry an environment snapshot')
      const forgedRun = await value.client.testRun.create({
        data: {
          id: 'forged-bound-run',
          runId: 'forged-bound-run-id',
          name: 'forged',
          targetProjectId: 'target-execution',
          environmentId: 'environment-execution',
          environmentSnapshotJson: sourceRun.environmentSnapshotJson,
          environmentSnapshotHash: sourceRun.environmentSnapshotHash,
          environmentSnapshotVersion: 1,
          browserEngine: 'CHROMIUM',
          intent: 'INDEPENDENT',
        },
      })
      await expect(
        value.client.$executeRawUnsafe(
          `INSERT INTO "QualityJourneyExecutionTestRun" ("id", "executionCycleId", "preparedCapsuleId", "testRunId", "runId") VALUES ('forged-binding', '${cycle.id}', 'forged-prepared', '${forgedRun.id}', '${forgedRun.runId}')`,
        ),
      ).rejects.toThrow('TestRun binding is outside the frozen cycle scope')
      await createTargetProjectFixture(value.client, {
        id: 'target-execution-foreign',
        kind: 'LOCAL_WORKSPACE',
        canonicalIdentity: 'path:foreign',
        canonicalPath: '/foreign',
        displayName: 'foreign',
        fingerprint: digest('f'),
      })
      await value.client.environment.create({
        data: {
          id: 'environment-execution-foreign',
          targetProjectId: 'target-execution-foreign',
          name: 'foreign',
          baseUrl: 'http://127.0.0.1:3001',
        },
      })
      await expect(
        value.client.$executeRawUnsafe(
          `INSERT INTO "QualityJourneyExecutionCycle" ("id", "journeyId", "targetProjectId", "cycleId", "preparedCapsulesJson", "preparedCapsulesHash", "environmentId", "environmentSnapshotJson", "environmentSnapshotHash", "environmentSnapshotVersion", "targetFingerprint", "browserEngine", "stateHash", "idempotencyKey", "requestHash") VALUES ('forged-cycle', '${value.journeyId}', 'target-execution-foreign', '${value.cycleId}', '[]', '${digest('a')}', 'environment-execution-foreign', '{}', '${digest('b')}', 1, '${digest('f')}', 'CHROMIUM', '${digest('c')}', 'forged-cycle', '${digest('d')}')`,
        ),
      ).rejects.toThrow('cycle does not belong to its journey target scope')
      const journey = await value.client.qualityJourney.findUniqueOrThrow({ where: { id: value.journeyId } })
      await expect(
        cancelQualityJourneyExecution(
          {
            journeyId: value.journeyId,
            targetProjectId: 'target-execution',
            cycleId: cycle.id,
            testRunIds: ['foreign-run'],
            reason: 'cancel scoped run',
            expectedStateHash: journey.stateHash,
            idempotencyKey: 'cancel',
          },
          value.client,
        ),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
      const runId = cycle.testRuns[0]!.testRunId
      const cancellation = {
        journeyId: value.journeyId,
        targetProjectId: 'target-execution',
        cycleId: cycle.id,
        testRunIds: [runId],
        reason: 'cancel scoped run',
        expectedStateHash: journey.stateHash,
        idempotencyKey: 'cancel',
      }
      await cancelQualityJourneyExecution(cancellation, value.client)
      await cancelQualityJourneyExecution(cancellation, value.client)
      expect(cancellations).toHaveLength(2)
      await expect(
        cancelQualityJourneyExecution(
          { ...cancellation, testRunIds: cycle.testRuns.map(run => run.testRunId).sort() },
          value.client,
        ),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
      expect(
        await value.client.qualityJourneyExecutionCycle.findUniqueOrThrow({ where: { id: cycle.id } }),
      ).toMatchObject({ status: 'RESERVED' })
      await expect(
        reconcileQualityJourneyExecution(
          {
            journeyId: value.journeyId,
            targetProjectId: 'target-execution',
            cycleId: 'foreign-cycle',
            idempotencyKey: 'x',
          },
          value.client,
        ),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' })
      expect(reconciliations).toEqual([])
    } finally {
      await value.client.$disconnect()
    }
  })

  it('creates two selective rerun successors from immutable predecessor snapshots', () => selectiveReruns(false))
  it('defers historical rerun approval until fresh permission and fences general starts', () => selectiveReruns(true))

  it('requires fresh scoped permission for generic reruns inheriting a native harmless check', async () => {
    // This coordinator fixture stubs only the already-qualified backend selector and runtime.
    const selection = vi.spyOn(nativePilot, 'nativePilotTarget').mockReturnValue('playwright')
    try {
      await selectiveReruns(false, true)
    } finally {
      selection.mockRestore()
    }
  })
  it.each([
    ['native to legacy', 'playwright', undefined],
    ['legacy to native', undefined, 'selenium'],
    ['Playwright to Selenium', 'playwright', 'selenium'],
    ['grant bytes modified', 'playwright', 'playwright'],
    ['grant revoked', 'playwright', 'playwright'],
  ] as const)('rejects permission drift from %s before reservation', async (fault, before, after) => {
    const op = 'browser.navigation.navigate.to.environment.base.url'
    const value = await fixture(op, op)
    const start = vi.fn(async () => undefined)
    registerQualityJourneyExecutionRuntimeAdapter({
      start,
      cancel: async () => undefined,
      reconcile: async () => undefined,
    })
    const selection = vi.spyOn(nativePilot, 'nativePilotTarget').mockReturnValue(before)
    try {
      const input = startInput(value, 'initial-mode-fence')
      // Exercise the coordinator scope check with a synthetic already-linked conversation.
      const chat = { conversationId: '68564ff5-dc37-42bc-9c42-cb195bcf630b', assertLinked: async () => undefined }
      await expect(
        startQualityJourneyExecution(input, value.client, trustedHumanCoordinatorSession, {
          ...chat,
          requestConsentOnly: true,
        }),
      ).resolves.toHaveProperty('consentRequired')
      const consent = await value.client.qualityJourneyExecutionConsent.findFirstOrThrow()
      await grantQualityJourneyExecutionConsent(
        {
          journeyId: value.journeyId,
          targetProjectId: 'target-execution',
          executionConsentId: consent.id,
          expectedScopeHash: consent.scopeHash,
        },
        value.client,
      )
      selection.mockReturnValue(after)
      if (fault === 'grant bytes modified')
        await expect(
          value.client.qualityJourneyExecutionConsent.update({
            where: { id: consent.id },
            data: { scopeJson: '{}' },
          }),
        ).rejects.toMatchObject({ code: 'P2003' })
      if (fault === 'grant revoked')
        await revokeQualityJourneyExecutionConsent(
          {
            journeyId: value.journeyId,
            targetProjectId: 'target-execution',
            executionConsentId: consent.id,
            expectedScopeHash: consent.scopeHash,
          },
          value.client,
        )
      await expect(
        startQualityJourneyExecution(
          { ...input, executionConsentId: consent.id },
          value.client,
          trustedHumanCoordinatorSession,
          {
            ...chat,
            approvalScopeHash: fault === 'grant bytes modified' ? digest('0') : consent.scopeHash,
          },
        ),
      ).rejects.toMatchObject({ code: fault === 'grant revoked' ? 'UNAUTHORIZED' : 'CONFLICT' })
      expect(await value.client.testRun.count()).toBe(0)
      expect(await value.client.runtimeCapsuleExecutionAttempt.count()).toBe(0)
      expect(await value.client.qualityJourneyExecutionConsent.findUnique({ where: { id: consent.id } })).toMatchObject(
        { status: fault === 'grant revoked' ? 'REVOKED' : 'GRANTED', usedAt: null },
      )
      expect(start).not.toHaveBeenCalled()
    } finally {
      selection.mockRestore()
      await value.client.$disconnect()
    }
  })

  it.each([
    ['typed to shared', 'target-execution', ''],
    ['shared to typed', '', 'target-execution'],
  ])('rejects a stale %s grant with the native runner unchanged', async (_label, before, after) => {
    const op = 'browser.navigation.navigate.to.environment.base.url'
    const value = await fixture(op, op)
    const start = vi.fn(async () => undefined)
    registerQualityJourneyExecutionRuntimeAdapter({
      start,
      cancel: async () => undefined,
      reconcile: async () => undefined,
    })
    const selection = vi.spyOn(nativePilot, 'nativePilotTarget').mockReturnValue('playwright')
    try {
      vi.stubEnv('APPRAISE_NATIVE_TYPED_PREFLIGHT_PROJECT', before)
      const input = startInput(value, 'typed-admission-mode-drift')
      await expect(startQualityJourneyExecution(input, value.client)).resolves.toHaveProperty('consentRequired')
      const grant = await value.client.qualityJourneyExecutionConsent.findFirstOrThrow()
      const scope = JSON.parse(grant.scopeJson)
      expect(scope.nativeTarget).toBe('playwright')
      expect(scope.nativePreflight).toBe(before ? 'typed-v1' : undefined)
      await grantQualityJourneyExecutionConsent(
        {
          journeyId: value.journeyId,
          targetProjectId: 'target-execution',
          executionConsentId: grant.id,
          expectedScopeHash: grant.scopeHash,
        },
        value.client,
      )
      vi.stubEnv('APPRAISE_NATIVE_TYPED_PREFLIGHT_PROJECT', after)
      await expect(
        startQualityJourneyExecution({ ...input, executionConsentId: grant.id }, value.client),
      ).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
      expect(await value.client.testRun.count()).toBe(0)
      expect(await value.client.runtimeCapsuleExecutionAttempt.count()).toBe(0)
      expect(await value.client.qualityJourneyExecutionConsent.findUnique({ where: { id: grant.id } })).toMatchObject({
        status: 'GRANTED',
        usedAt: null,
      })
      expect(start).not.toHaveBeenCalled()
    } finally {
      selection.mockRestore()
      vi.unstubAllEnvs()
      await value.client.$disconnect()
    }
  })

  it.each([
    ['browser.forms.fill', 'playwright'],
    ['browser.forms.fill', 'selenium'],
    ['browser.input.clear', 'playwright'],
    ['browser.input.clear', 'selenium'],
  ] as const)('rejects unapproved %s before consent for a typed %s project', async (operation, target) => {
    const value = await fixture(operation)
    const start = vi.fn(async () => undefined)
    registerQualityJourneyExecutionRuntimeAdapter({
      start,
      cancel: async () => undefined,
      reconcile: async () => undefined,
    })
    try {
      vi.stubEnv('APPRAISE_NATIVE_JOURNEY_PROJECT', 'target-execution')
      vi.stubEnv('APPRAISE_NATIVE_JOURNEY_TARGET', target)
      vi.stubEnv('APPRAISE_NATIVE_TYPED_PREFLIGHT_PROJECT', 'target-execution')
      await expect(startQualityJourneyExecution(startInput(value), value.client)).rejects.toMatchObject({
        code: 'CONFLICT',
      })
      expect(await value.client.qualityJourneyExecutionConsent.count()).toBe(0)
      expect(await value.client.testRun.count()).toBe(0)
      expect(await value.client.runtimeCapsuleExecutionAttempt.count()).toBe(0)
      expect(start).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllEnvs()
      await value.client.$disconnect()
    }
  })

  it.each(['playwright', 'selenium'] as const)(
    'keeps an approved locator click on Cucumber before consent for a typed %s project',
    async target => {
      const value = await fixture('browser.mouse.click')
      const start = vi.fn(async () => undefined)
      registerQualityJourneyExecutionRuntimeAdapter({
        start,
        cancel: async () => undefined,
        reconcile: async () => undefined,
      })
      try {
        vi.stubEnv('APPRAISE_NATIVE_JOURNEY_PROJECT', 'target-execution')
        vi.stubEnv('APPRAISE_NATIVE_JOURNEY_TARGET', target)
        vi.stubEnv('APPRAISE_NATIVE_TYPED_PREFLIGHT_PROJECT', 'target-execution')
        await expect(startQualityJourneyExecution(startInput(value), value.client)).resolves.toHaveProperty(
          'consentRequired',
        )
        const grant = await value.client.qualityJourneyExecutionConsent.findFirstOrThrow()
        expect(JSON.parse(grant.scopeJson)).not.toHaveProperty('nativeTarget')
        expect(JSON.parse(grant.scopeJson)).not.toHaveProperty('nativePreflight')
        expect(await value.client.testRun.count()).toBe(0)
        expect(await value.client.runtimeCapsuleExecutionAttempt.count()).toBe(0)
        expect(start).not.toHaveBeenCalled()
      } finally {
        vi.unstubAllEnvs()
        await value.client.$disconnect()
      }
    },
  )

  it('rejects a native grant if selection rolls back before initial confirmation', async () => {
    const op = 'browser.navigation.navigate.to.environment.base.url'
    const value = await fixture(op, op)
    const start = vi.fn(async () => undefined)
    registerQualityJourneyExecutionRuntimeAdapter({
      start,
      cancel: async () => undefined,
      reconcile: async () => undefined,
    })
    const selection = vi.spyOn(nativePilot, 'nativePilotTarget').mockReturnValue('playwright')
    try {
      const input = startInput(value, 'rolled-back-before-confirmation')
      await expect(startQualityJourneyExecution(input, value.client)).resolves.toHaveProperty('consentRequired')
      const consent = await value.client.qualityJourneyExecutionConsent.findFirstOrThrow()
      await grantQualityJourneyExecutionConsent(
        {
          journeyId: value.journeyId,
          targetProjectId: 'target-execution',
          executionConsentId: consent.id,
          expectedScopeHash: consent.scopeHash,
        },
        value.client,
      )
      selection.mockReturnValue(undefined)
      await expect(
        startQualityJourneyExecution({ ...input, executionConsentId: consent.id }, value.client),
      ).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
      expect(await value.client.testRun.count()).toBe(0)
      expect(await value.client.qualityJourneyExecutionConsent.findUnique({ where: { id: consent.id } })).toMatchObject(
        { status: 'GRANTED', usedAt: null },
      )
      expect(start).not.toHaveBeenCalled()
    } finally {
      selection.mockRestore()
      await value.client.$disconnect()
    }
  })

  it('keeps frozen singleton labels through historical confirmation, readiness and launch admission', () =>
    selectiveReruns(true, false, true))

  async function selectiveReruns(historicalReview: boolean, nativeHarmless = false, rename = false) {
    const operation = nativeHarmless ? 'browser.navigation.navigate.to.environment.base.url' : 'browser.mouse.click'
    const value = await fixture(operation, operation, 2, rename, undefined, false, false, true)
    const start = vi.fn(async () => undefined)
    registerQualityJourneyExecutionRuntimeAdapter({
      start,
      cancel: async () => undefined,
      reconcile: async () => undefined,
    })
    try {
      if (historicalReview)
        await pinRequiredStage(
          value.client,
          { targetProjectId: 'target-execution', journeyId: value.journeyId },
          'BEFORE_EXECUTION',
        )
      const requested = await startQualityJourneyExecution(startInput(value, 'initial'), value.client)
      const initialConsent = await value.client.qualityJourneyExecutionConsent.findFirstOrThrow()
      await grantQualityJourneyExecutionConsent(
        {
          journeyId: value.journeyId,
          targetProjectId: 'target-execution',
          executionConsentId: initialConsent.id,
          expectedScopeHash: initialConsent.scopeHash,
        },
        value.client,
      )
      const initial = startedExecution(
        await startQualityJourneyExecution(
          { ...startInput(value, 'initial'), executionConsentId: initialConsent.id },
          value.client,
        ),
      )
      expect(requested).toHaveProperty('consentRequired')
      const terminalize = async (executionCycleId: string, receiptId: string) => {
        const binding = await value.client.qualityJourneyExecutionTestRun.findFirstOrThrow({
          where: { executionCycleId },
        })
        await value.client.testRun.update({
          where: { id: binding.testRunId },
          data: { status: 'COMPLETED', result: 'FAILED' },
        })
        await value.client.qualityJourneyExecutionCycle.update({
          where: { id: executionCycleId },
          data: { status: 'COMPLETED' },
        })
        await value.client.qualityJourneyExecutionEvidenceReceipt.create({
          data: {
            id: receiptId,
            executionCycleId,
            testRunId: binding.testRunId,
            runtimeBytesHash: digest('a'),
            receiptHash: digest(receiptId.at(-1)!),
            evidenceJson: '{}',
          },
        })
        const journey = await value.client.qualityJourney.findUniqueOrThrow({ where: { id: value.journeyId } })
        const triage = createQualityJourneyKernelState({
          journeyId: value.journeyId,
          targetProjectId: 'target-execution',
          activeCycleId: journey.activeCycleId,
          stage: 'TRIAGE',
        })
        await value.client.qualityJourney.update({
          where: { id: value.journeyId },
          data: { stage: 'TRIAGE', stateHash: triage.stateHash },
        })
        return triage.stateHash
      }
      let stateHash = await terminalize(initial.cycles[0]!.id, 'evidence-1')
      const rerun = async (sourceCycleId: string, receiptId: string, key: string) => {
        const historical = historicalReview && key === 'two'
        const runKey = historical ? historicalRunRerunKey('previous-run') : `rerun-${key}`
        const proposal = await proposeQualityJourneyRerun(
          {
            journeyId: value.journeyId,
            targetProjectId: 'target-execution',
            sourceCycleId,
            sourceEvidenceReceiptIds: [receiptId],
            selectedScenarioRevisionIds: ['scenario-r1'],
            reason: 'repeat exact scenario',
            idempotencyKey: historical ? runKey : `proposal-${key}`,
          },
          value.client,
        )
        const approval = {
          journeyId: value.journeyId,
          targetProjectId: 'target-execution',
          proposalId: proposal.id,
          expectedProposalHash: proposal.proposalHash,
        }
        const selection = {
          journeyId: value.journeyId,
          targetProjectId: 'target-execution',
          proposalId: proposal.id,
          environmentId: 'environment-execution',
          expectedStateHash: stateHash,
          idempotencyKey: runKey,
        }
        if (key === 'two') {
          expect(proposal.reportRevisionId).toBe('rerun-report')
          await value.client.qualityJourney.update({
            where: { id: value.journeyId },
            data: { activeTriageReportId: null },
          })
          await expect(
            historical
              ? startQualityJourneyRerun(selection, value.client, trustedHumanCoordinatorSession, { mode: 'REQUEST' })
              : approveQualityJourneyRerun(approval, value.client),
          ).rejects.toMatchObject({ code: 'CONFLICT' })
          await value.client.qualityJourney.update({
            where: { id: value.journeyId },
            data: { activeTriageReportId: 'rerun-report' },
          })
        }
        if (historical) {
          await expect(approveQualityJourneyRerun(approval, value.client)).rejects.toMatchObject({
            code: 'UNAUTHORIZED',
          })
        } else {
          await approveQualityJourneyRerun(approval, value.client)
          if (key === 'two') {
            expect(
              await value.client.qualityJourneyReportReview.findUnique({ where: { reportRevisionId: 'rerun-report' } }),
            ).toMatchObject({ kind: 'RERUN_APPROVED' })
            await expect(
              requestQualityJourneyReportRevision(
                {
                  journeyId: value.journeyId,
                  targetProjectId: 'target-execution',
                  reportRevisionId: 'rerun-report',
                  expectedReportHash: digest('e'),
                  expectedStateHash: stateHash,
                  idempotencyKey: 'competing-report-review',
                  feedback: 'Cannot supersede an approved rerun.',
                },
                value.client,
              ),
            ).rejects.toMatchObject({ code: 'CONFLICT' })
          }
        }
        const first = await startQualityJourneyRerun(
          selection,
          value.client,
          historical ? trustedHumanCoordinatorSession : undefined,
          historical ? { mode: 'REQUEST' } : undefined,
        )
        expect(first).toHaveProperty('consentRequired')
        const consent = await value.client.qualityJourneyExecutionConsent.findFirstOrThrow({
          where: { status: 'REQUESTED' },
          orderBy: { createdAt: 'desc' },
        })
        if (nativeHarmless) {
          const scope = JSON.parse(consent.scopeJson)
          expect(scope).toMatchObject({ nativeTarget: 'playwright', actions: ['READ_ONLY_EXECUTION'] })
          expect(consent.id).not.toBe(initialConsent.id)
        }
        if (!historical)
          await grantQualityJourneyExecutionConsent(
            {
              journeyId: value.journeyId,
              targetProjectId: 'target-execution',
              executionConsentId: consent.id,
              expectedScopeHash: consent.scopeHash,
            },
            value.client,
          )
        const request = { ...selection, executionConsentId: consent.id }
        if (key === 'one') {
          start.mockRejectedValueOnce(new Error('Runner reply interrupted after reservation'))
          await expect(startQualityJourneyRerun(request, value.client)).rejects.toThrow('Runner reply interrupted')
          await expect(
            startQualityJourneyRerun({ ...request, idempotencyKey: 'unrelated-key' }, value.client),
          ).rejects.toMatchObject({ code: 'CONFLICT' })
        }
        if (historical) {
          // An abandoned preview leaves the report open for revision or closure. Neither old execution
          // callers nor the generic approval command can convert this proposal to launch authority.
          expect(
            await value.client.qualityJourneyReportReview.count({ where: { reportRevisionId: 'rerun-report' } }),
          ).toBe(0)
          expect(
            await value.client.qualityJourneyExecutionRerunProposal.findUniqueOrThrow({ where: { id: proposal.id } }),
          ).toMatchObject({ status: 'PROPOSED', approvedAt: null })
          await expect(startQualityJourneyRerun(request, value.client)).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
          await expect(
            startQualityJourneyRerun(request, value.client, trustedHumanCoordinatorSession),
          ).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
          const previousCount = await value.client.qualityJourneyExecutionCycle.count()
          const ask = { ...request, executionConsentId: undefined }
          const oldTarget = await value.client.environment.update({
            where: { id: request.environmentId },
            data: { scopeVersion: { increment: 1 } },
          })
          await expect(
            startQualityJourneyRerun(ask, value.client, trustedHumanCoordinatorSession, { mode: 'REQUEST' }),
          ).rejects.toThrow(/original run target changed/)
          await value.client.environment.update({
            where: { id: oldTarget.id },
            data: { scopeVersion: oldTarget.scopeVersion - 1 },
          })
          const permission = await startQualityJourneyRerun(ask, value.client, trustedHumanCoordinatorSession, {
            mode: 'REQUEST',
          })
          expect(permission).toMatchObject({
            consentRequired: { executionConsentId: consent.id, scopeHash: consent.scopeHash },
          })
          await expect(
            startQualityJourneyRerun(
              { ...request, executionConsentId: initialConsent.id },
              value.client,
              trustedHumanCoordinatorSession,
              { mode: 'CONFIRM', scopeHash: consent.scopeHash },
            ),
          ).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
          expect(await value.client.qualityJourneyExecutionCycle.count()).toBe(previousCount)
          expect(
            await value.client.qualityJourneyReportReview.count({ where: { reportRevisionId: 'rerun-report' } }),
          ).toBe(0)
          const otherClient = new PrismaClient({
            datasources: { db: { url: `file:${value.databasePath}?connection_limit=1` } },
          })
          const confirm = (client: PrismaClient) =>
            startQualityJourneyRerun(request, client, trustedHumanCoordinatorSession, {
              mode: 'CONFIRM',
              scopeHash: consent.scopeHash,
            })
          try {
            const results = await Promise.all([confirm(value.client), confirm(otherClient)])
            const cycleIds = results.map(result => startedExecution(result).cycles[0]!.id)
            expect(cycleIds[1]).toBe(cycleIds[0])
          } finally {
            await otherClient.$disconnect()
          }
          const confirmed = await confirm(value.client)
          expect(await value.client.qualityJourneyExecutionCycle.count()).toBe(previousCount + 1)
          expect(
            await value.client.qualityJourneyReportReview.findUnique({ where: { reportRevisionId: 'rerun-report' } }),
          ).toMatchObject({ kind: 'RERUN_APPROVED' })
          return confirmed
        }
        return startQualityJourneyRerun(request, value.client)
      }
      const first = startedExecution(await rerun(initial.cycles[0]!.id, 'evidence-1', 'one'))
      // The legacy fixture targets the same case twice, so it cannot share a run.
      expect(initial.cycles[0]!.testRuns).toHaveLength(2)
      expect(first.cycles[0]!.testRuns).toHaveLength(1)
      stateHash = await terminalize(first.cycles[0]!.id, 'evidence-2')
      // Report review supports the same managed rerun, bound to the exact reviewed report.
      const active = await value.client.qualityJourney.findUniqueOrThrow({ where: { id: value.journeyId } })
      await value.client.qualityJourneyWorkItem.create({
        data: {
          id: 'rerun-report-work',
          journeyId: value.journeyId,
          targetProjectId: 'target-execution',
          cycleId: active.activeCycleId,
          role: 'TRIAGER',
          status: 'COMPLETED',
          inputHash: digest('d'),
          roleContractDigest: digest('d'),
        },
      })
      await value.client.qualityJourneyTriageAssignment.create({
        data: {
          id: 'rerun-report-assignment',
          journeyId: value.journeyId,
          executionCycleId: first.cycles[0]!.id,
          workItemId: 'rerun-report-work',
          inputHash: digest('d'),
          inputJson: '{}',
        },
      })
      await value.client.qualityJourneyTriageReport.create({
        data: {
          id: 'rerun-report',
          journeyId: value.journeyId,
          assignmentId: 'rerun-report-assignment',
          contentHash: digest('e'),
          reportJson: '{}',
          idempotencyKey: 'rerun-report',
          requestHash: digest('e'),
        },
      })
      await expect(
        value.client.qualityJourneyReportReview.create({
          data: {
            id: 'bad-successor-review',
            journeyId: value.journeyId,
            reportRevisionId: 'rerun-report',
            kind: 'AUTOMATION_CORRECTION_APPROVED',
            feedback: 'bad',
            idempotencyKey: 'bad-successor',
            requestHash: digest('d'),
            successorCycleId: 'nonexistent-cycle',
          },
        }),
      ).rejects.toThrow(/successor scope mismatch|Foreign key constraint/)
      const foreignJourney = await createQualityJourney(
        {
          targetProjectId: 'target-execution',
          idempotencyKey: 'foreign-rerun-review-journey',
          requirement: { objective: 'Other journey.' },
        },
        value.client,
      )
      await expect(
        value.client.qualityJourneyReportReview.create({
          data: {
            id: 'cross-successor-review',
            journeyId: value.journeyId,
            reportRevisionId: 'rerun-report',
            kind: 'AUTOMATION_CORRECTION_APPROVED',
            feedback: 'bad',
            idempotencyKey: 'cross-successor',
            requestHash: digest('d'),
            successorCycleId: foreignJourney.journey.activeCycleId,
          },
        }),
      ).rejects.toThrow(/successor scope mismatch|Foreign key constraint/)
      const reviewed = createQualityJourneyKernelState({
        journeyId: value.journeyId,
        targetProjectId: 'target-execution',
        activeCycleId: active.activeCycleId,
        stage: 'REPORT_REVIEW',
      })
      await value.client.qualityJourney.update({
        where: { id: value.journeyId },
        data: { stage: 'REPORT_REVIEW', stateHash: reviewed.stateHash, activeTriageReportId: 'rerun-report' },
      })
      stateHash = reviewed.stateHash
      if (rename) {
        await value.client.testCase.update({ where: { id: 'case-execution' }, data: { title: 'New case title' } })
        await value.client.testSuite.update({ where: { id: 'suite-execution' }, data: { name: 'New suite name' } })
      }
      const second = startedExecution(await rerun(first.cycles[0]!.id, 'evidence-2', 'two'))
      if (rename) {
        const executionCycleId = second.cycles[0]!.id
        const scope = { journeyId: value.journeyId, targetProjectId: 'target-execution', executionCycleId }
        expect(await readJourneyStageGate(scope, 'BEFORE_EXECUTION', value.client)).toMatchObject({ blocked: false })
        const { testRunId } = await value.client.qualityJourneyExecutionTestRun.findFirstOrThrow({
          where: { executionCycleId },
        })
        await value.client.$transaction(async tx => {
          const retained = await validateRetainedExecutionUseForTestRunInTransaction(tx, testRunId)
          const service = new RuntimeCapsuleTestRunService(value.client)
          await service['assertJourneyLaunchAdmitted'](tx, testRunId, retained.executionIdentity)
        })
      }
      expect(second.cycles[0]!.id).not.toBe(first.cycles[0]!.id)
      expect(start).toHaveBeenCalledTimes(3)
      expect(await value.client.qualityJourneyCycle.count({ where: { journeyId: value.journeyId } })).toBe(3)
    } finally {
      await value.client.$disconnect()
    }
  }
})
