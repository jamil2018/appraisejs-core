import { copyFile, mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { PrismaClient } from '@prisma/client'
import { describe, expect, it } from 'vitest'
import { callM10WorkerMcp, prepareM10AutomationFixture, type M10OfflineDispatchEvent } from '@/test/m10-journey-fixture'
import { failedExecution, mcpReport, report, triager } from '@/test/m10-runtime-fixture'
import { resetQualityJourneyExecutionRuntimeAdapter } from './quality-journey-execution-service'
import { createManagedQualityJourneyRoleDelivery } from './quality-journey-managed-role-delivery'

type Json = Record<string, unknown>

/** The Analyzer never supplies these charter fields; the delivery adds them from its own binding. */
function workerArguments(event: M10OfflineDispatchEvent) {
  const args = structuredClone(event.arguments)
  if (event.binding.role === 'REQUIREMENT_ANALYZER') {
    const charter = args.charter as Json
    for (const field of ['schemaVersion', 'journeyId', 'targetProjectId']) delete charter[field]
  }
  return args
}

function changedArguments(role: string, original: Json) {
  const args = structuredClone(original) as Record<string, Json>
  if (role === 'REQUIREMENT_ANALYZER') args.charter!.assumptions = ['Changed after acceptance.']
  else if (role === 'TEST_SCENARIO_DESIGNER') args.portfolio!.coverageRationale = 'Changed after acceptance.'
  else if (role === 'AUTOMATOR') args.scenarios = [] as unknown as Json
  else if (role === 'TRIAGER') args.report!.summary = 'Changed after acceptance.'
  else args.bundle!.changed = true
  return args
}

/** Each role runs on its own copy of the Journey database, so the fixture can advance independently. */
async function deliverOnce(event: M10OfflineDispatchEvent) {
  const { role, attemptId } = event.binding
  const root = await mkdtemp(path.join(os.tmpdir(), 'appraise-role-delivery-'))
  const databasePath = path.join(root, 'role.db')
  await copyFile(event.databasePath, databasePath)
  const client = new PrismaClient({ datasources: { db: { url: `file:${databasePath}` } } })
  const accepted = () => client.qualityJourneyExternalSubmissionAcceptance.count({ where: { attemptId } })
  try {
    const delivery = await createManagedQualityJourneyRoleDelivery({
      binding: event.binding,
      canonicalDefinitions: event.canonicalDefinitions,
      client,
    })
    const call = { callId: `call-${role}`, toolName: event.toolName, arguments: workerArguments(event) }
    const foreignTool = role === 'TRIAGER' ? 'quality_journey_analysis_submit' : 'quality_journey_triage_submit'
    await expect(delivery.invoke({ ...call, toolName: foreignTool })).rejects.toThrow()
    expect(await delivery.readCommitted(call)).toBeNull()
    expect(await accepted()).toBe(0)

    const first = await delivery.invoke(call)
    expect(first.receipt.accepted).toBe(true)
    // The accepted call can be read back or repeated, but a changed payload under the same key cannot replace it.
    expect((await delivery.invoke(call)).receipt).toEqual(first.receipt)
    expect(await delivery.readCommitted(call)).toEqual(first.receipt)
    const changed = { ...call, arguments: changedArguments(role, call.arguments) }
    await expect(delivery.invoke(changed)).rejects.toThrow('Changed')
    expect(await delivery.readCommitted(changed)).toBeNull()
    expect(await accepted()).toBe(1)
  } finally {
    await client.$disconnect()
    await rm(root, { recursive: true, force: true })
  }
  return role
}

describe('managed role delivery', () => {
  it('accepts each role submission once and refuses foreign tools and changed replays', async () => {
    const roles: string[] = []
    const f = await prepareM10AutomationFixture(undefined, {
      async dispatch(event) {
        roles.push(await deliverOnce(event))
        return event.directInvoke()
      },
    })
    try {
      await failedExecution(f)
      const triage = await triager(f)
      const args = { idempotencyKey: 'managed-triage-submit', report: mcpReport(report(triage.assignment)) }
      roles.push(
        await deliverOnce({
          binding: triage.workerBinding,
          client: f.client,
          databasePath: f.databasePath,
          canonicalDefinitions: f.canonicalDefinitions,
          toolName: 'quality_journey_triage_submit',
          arguments: args,
          directInvoke: () => callM10WorkerMcp(triage.gateway, 'quality_journey_triage_submit', args),
        }),
      )
      expect(roles).toEqual([
        'REQUIREMENT_ANALYZER',
        'SCOUT',
        'RESOURCE_EXPLORER',
        'TEST_SCENARIO_DESIGNER',
        'AUTOMATOR',
        'TRIAGER',
      ])
    } finally {
      resetQualityJourneyExecutionRuntimeAdapter()
      await f.cleanup()
    }
  }, 30_000)
})
