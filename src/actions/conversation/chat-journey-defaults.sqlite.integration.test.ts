import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PrismaClient } from '@prisma/client'
import { expect, it, vi } from 'vitest'

import { getQualityJourneyDraft } from '@/services/coordinator/quality-journey-draft-service'
import { savePersonalDefaults, saveProjectDefaults } from '@/services/workspace-defaults/workspace-defaults-service'
import { copyMigratedTestDatabase, createTargetProjectFixture } from '@/test/migrated-test-database'
import { submitConversationMessage } from './conversation-actions'

const fixture = vi.hoisted(() => ({
  projectId: 'checkout',
  db: undefined as PrismaClient | undefined,
  send: vi.fn(),
  catalog: vi.fn(),
}))
vi.mock('@/config/db-config', () => ({
  get default() {
    return fixture.db
  },
}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/active-project', () => ({ requireActiveProjectForMutation: async () => ({ id: fixture.projectId }) }))
vi.mock('./conversation-reply-actions', () => ({ replyToPlainConversationMessage: fixture.send }))
vi.mock('@/services/coordinator/app-managed-journey-provider-cache', () => ({
  readCurrentManagedJourneyProviderChoices: fixture.catalog,
}))

it('seeds the first Chat brief once, preserves explicit choices and reopens without re-reading defaults or granting access', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'appraise-chat-settings-'))
  const file = join(directory, 'chat.db')
  const open = () => new PrismaClient({ datasources: { db: { url: 'file:' + file + '?connection_limit=1' } } })
  const projectId = fixture.projectId
  try {
    await copyMigratedTestDatabase(file)
    const client = (fixture.db = open())
    await createTargetProjectFixture(client, {
      id: projectId,
      kind: 'LOCAL_WORKSPACE',
      canonicalIdentity: 'chat-settings',
      fingerprint: projectId,
      displayName: 'Checkout',
    })
    for (const id of ['local', 'staging']) {
      await client.environment.create({
        data: { id, name: id, targetProjectId: projectId, baseUrl: 'https://' + id + '.test' },
      })
    }
    const chat = { provider: 'CHATGPT', model: 'gpt-6.2-sol', effort: 'low' }
    await savePersonalDefaults({ chat, journey: { provider: 'CODEX', model: 'gpt-6.1-sol' }, autonomy: 'BALANCED' })
    await saveProjectDefaults(projectId, {
      journey: { provider: 'CLAUDE_CODE', model: 'opus', effort: 'high' },
      environmentId: 'local',
      journeyExplorationEnvironmentId: 'staging',
    })
    const turn = {
      projectId,
      content: 'Test Explore route',
      idempotencyKey: randomUUID(),
      replySelection: { ...chat, useJourneyDefaults: true, autonomy: 'FULL' },
    }
    const response = await submitConversationMessage(turn)
    expect(response).toMatchObject({ success: true })
    if (!response.success) throw new Error(response.error)
    const saved = await client.projectConversation.findUniqueOrThrow({ where: { id: response.conversationId } })
    expect(JSON.parse(saved.replySelectionJson!)).toEqual(turn.replySelection)
    const scope = { targetProjectId: projectId, draftId: saved.journeyDraftId! }
    const draft = await getQualityJourneyDraft(scope)
    expect(draft).toMatchObject({
      version: 1,
      managedWorkerProvider: 'CLAUDE_CODE',
      managedWorkerModel: 'opus',
      managedWorkerEffort: 'high',
    })
    expect(draft.requirement).toEqual({ objective: turn.content, environmentIds: ['staging'] })
    const explicit = await submitConversationMessage({ ...turn, idempotencyKey: randomUUID(), replySelection: chat })
    expect(explicit).toMatchObject({ success: true })
    if (!explicit.success) throw new Error(explicit.error)
    const other = await client.projectConversation.findUniqueOrThrow({ where: { id: explicit.conversationId } })
    expect(await getQualityJourneyDraft({ ...scope, draftId: other.journeyDraftId! })).toMatchObject({
      managedWorkerProvider: chat.provider,
      managedWorkerModel: chat.model,
      managedWorkerEffort: chat.effort,
    })

    await saveProjectDefaults(projectId, { journeyExplorationEnvironmentId: 'local' })
    await client.$disconnect()
    const reopened = (fixture.db = open())
    expect(await submitConversationMessage(turn)).toEqual(response)
    expect(await getQualityJourneyDraft(scope)).toEqual(draft)
    expect(await reopened.qualityJourneyDraft.count()).toBe(2)
    expect(await reopened.qualityJourney.count()).toBe(0)
    expect(await reopened.qualityJourneyProviderDispatchIntent.count()).toBe(0)
    expect(await reopened.qualityJourneyExecutionConsent.count()).toBe(0)
    expect(fixture.send).not.toHaveBeenCalled()
    expect(fixture.catalog).not.toHaveBeenCalled()
  } finally {
    await fixture.db?.$disconnect()
    await rm(directory, { recursive: true, force: true })
  }
}, 30000)
