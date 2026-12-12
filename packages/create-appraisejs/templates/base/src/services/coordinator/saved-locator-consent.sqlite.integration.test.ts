import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { PrismaClient } from '@prisma/client'
import { expect, it } from 'vitest'
import { copyMigratedTestDatabase } from '@/test/migrated-test-database'
import { seedPreparedJourneyExecution } from '@/test/prepared-journey-execution-fixture'
import { trustedHumanCoordinatorSession } from './quality-journey-coordinator-session'
import { startQualityJourneyExecution } from './quality-journey-execution-service'

it('refuses changed saved locator revisions before permission review and before chat confirmation', async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'appraise-saved-locator-permission-'))
  const database = path.join(workspace, 'fixture.db')
  const client = new PrismaClient({ datasources: { db: { url: 'file:' + database + '?connection_limit=1' } } })
  try {
    await copyMigratedTestDatabase(database)
    const fixture = await seedPreparedJourneyExecution(client, workspace, {
      actualOperationId: 'browser.mouse.click',
      approvedOperationId: 'browser.mouse.click',
      consentFixture: true,
      realRuntime: true,
      sealSavedLocators: true,
    })
    const input = {
      journeyId: fixture.journeyId,
      targetProjectId: fixture.targetProjectId,
      environmentId: 'environment-execution',
      expectedStateHash: fixture.stateHash,
      preparedRuntimeCapsuleIds: fixture.preparedRuntimeCapsuleIds,
      idempotencyKey: 'locator-review',
    }
    const chat = { conversationId: '68564ff5-dc37-42bc-9c42-cb195bcf630b', assertLinked: async () => undefined }
    const preview = () =>
      startQualityJourneyExecution(input, client, trustedHumanCoordinatorSession, { ...chat, requestConsentOnly: true })
    const original = await client.locator.findUniqueOrThrow({ where: { id: 'checkout-confirmation' } })
    const setRevision = (updatedAt: Date) => client.locator.update({ where: { id: original.id }, data: { updatedAt } })
    const changed = new Date(original.updatedAt.getTime() + 1)
    await setRevision(changed)
    await expect(preview()).rejects.toThrow(/saved locator changed/i)
    expect(await client.qualityJourneyExecutionConsent.count()).toBe(0)
    await setRevision(original.updatedAt)
    await expect(preview()).resolves.toHaveProperty('consentRequired')
    const consent = await client.qualityJourneyExecutionConsent.findFirstOrThrow()
    await setRevision(changed)
    await expect(
      startQualityJourneyExecution(
        { ...input, executionConsentId: consent.id },
        client,
        trustedHumanCoordinatorSession,
        { ...chat, approvalScopeHash: consent.scopeHash },
      ),
    ).rejects.toThrow(/saved locator changed/i)
    expect(await client.qualityJourneyExecutionConsent.findUnique({ where: { id: consent.id } })).toMatchObject({
      status: 'REQUESTED',
      grantedAt: null,
      usedAt: null,
    })
    expect(await client.qualityJourneyExecutionCycle.count()).toBe(0)
    expect(await client.testRun.count()).toBe(0)
  } finally {
    await client.$disconnect()
    await rm(workspace, { recursive: true, force: true })
  }
}, 60_000)
