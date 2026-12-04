import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { PrismaClient } from '@prisma/client'
import { expect, it } from 'vitest'
import { hashQualityJourneyRequirement } from '@/lib/quality-journey'
import { copyMigratedTestDatabase, createTargetProjectFixture } from '@/test/migrated-test-database'
import {
  confirmQualityJourneyDraft,
  getQualityJourneyDraft,
  saveQualityJourneyDraft,
} from '@/services/coordinator/quality-journey-draft-service'
import {
  getLatestConversationJourney,
  listRecentProjectConversations,
  listProjectConversations,
  replayConversationTurn,
  appendConversationTurn,
} from './conversation-service'
import { openJourneyConversation, readJourneyConversation } from './journey-conversation-service'
import { readRecentJourneyAgentMessages } from './journey-conversation-thread-storage'

it('recovers the same edited Journey and original chat across confirmation, replay, and restart', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'appraise-chat-brief-'))
  const database = path.join(directory, 'chat.db')
  await copyMigratedTestDatabase(database)
  const options = { datasources: { db: { url: `file:${database}` } } }
  let client = new PrismaClient(options)
  try {
    const targetProjectId = 'checkout-project'
    await createTargetProjectFixture(client, {
      id: targetProjectId,
      kind: 'LOCAL_WORKSPACE',
      canonicalIdentity: `path:${directory}`,
      canonicalPath: directory,
      fingerprint: 'checkout-local',
      displayName: 'Checkout',
    })
    const turn = {
      targetProjectId,
      content: 'Test guest checkout',
      idempotencyKey: randomUUID(),
      reply: { content: 'Review the brief.', offerJourneyBrief: true as const },
    }
    const { conversation, messages } = await appendConversationTurn(turn, client)
    const scope = { targetProjectId, conversationId: conversation.id }
    const offer = messages[1].records[0]
    expect(offer).toMatchObject({ kind: 'QUALITY_JOURNEY', journeyDraftId: expect.any(String) })
    const prepared = await getQualityJourneyDraft({ targetProjectId, draftId: offer.journeyDraftId! }, client)
    expect(prepared.requirement.objective).toBe(turn.content)
    expect((await appendConversationTurn(turn, client)).messages).toEqual(messages)
    await expect(
      appendConversationTurn({ ...turn, conversationId: conversation.id, targetProjectId: 'other' }, client),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
    const repeated = await appendConversationTurn(
      { ...turn, ...scope, content: 'Test card payment', idempotencyKey: randomUUID() },
      client,
    )
    expect(repeated.messages[1].records).toEqual([])
    expect(await client.qualityJourneyDraft.count()).toBe(1)
    expect(await client.qualityJourney.count()).toBe(0)
    expect(await getLatestConversationJourney(scope, client)).toBeUndefined()
    expect((await listRecentProjectConversations([targetProjectId], client))[targetProjectId]).toHaveLength(1)
    const requirement = { objective: 'Test guest checkout with a single item' }
    const draft = await saveQualityJourneyDraft(
      {
        targetProjectId,
        draftId: prepared.id,
        expectedVersion: prepared.version,
        currentStep: 0,
        requirement,
      },
      client,
    )
    const start = {
      targetProjectId,
      draftId: draft.id,
      expectedVersion: draft.version,
      expectedDraftHash: draft.draftHash,
      requirementHash: hashQualityJourneyRequirement(requirement),
    }
    const result = await confirmQualityJourneyDraft(start, client)
    await client.$disconnect()
    client = new PrismaClient(options)
    const journey = { targetProjectId, journeyId: result.journeyId }
    expect(await confirmQualityJourneyDraft(start, client)).toEqual({ ...result, replayed: true })
    expect((await replayConversationTurn(turn, client))?.conversation.id).toBe(conversation.id)
    expect(await getLatestConversationJourney(scope, client)).toBe(journey.journeyId)
    expect(await getLatestConversationJourney({ ...scope, targetProjectId: 'other' }, client)).toBeUndefined()
    expect(await openJourneyConversation(journey, client)).toBe(conversation.id)
    expect(await listProjectConversations({ targetProjectId }, client)).toMatchObject([
      { id: conversation.id, journeyId: journey.journeyId },
    ])
    expect((await readJourneyConversation(journey, undefined, client))?.messages[0].content).toBe(turn.content)
    expect(await readJourneyConversation({ ...journey, targetProjectId: 'other' }, undefined, client)).toBeNull()
    expect((await listRecentProjectConversations([targetProjectId], client))[targetProjectId]).toEqual([])
    await client.projectConversationMessage.create({
      data: {
        conversationId: conversation.id,
        id: 'journey-agent:fixture',
        ordinal: 5,
        turnId: 'agent',
        role: 'APPRAISE',
        content: 'Reviewing the brief.',
      },
    })
    expect((await readRecentJourneyAgentMessages(journey, client))[0].content).toBe('Reviewing the brief.')
    expect(await client.projectConversation.count()).toBe(1)
    expect(await client.qualityJourney.count()).toBe(1)
    expect(await client.qualityJourneyAnalysisDecision.count()).toBe(0)
    expect(await client.qualityJourneyScenarioDecision.count()).toBe(0)
    expect(await client.qualityJourneyExecutionConsent.count()).toBe(0)
    expect(await client.qualityJourneyExecutionCycle.count()).toBe(0)
    expect(await client.testRun.count()).toBe(0)
  } finally {
    await client.$disconnect()
    await rm(directory, { recursive: true, force: true })
  }
})
