import { listWorkspaceHistory } from './workspace-history'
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
  getProjectConversation,
  listRecentProjectConversations,
  listProjectConversations,
  replayConversationTurn,
  appendConversationTurn,
} from './conversation-service'
import { openJourneyConversation, readJourneyConversation } from './journey-conversation-service'
import { createAppManagedJourney } from '@/services/coordinator/quality-journey-service'
import { appendJourneyAgentMessage, readRecentJourneyAgentMessages } from './journey-conversation-thread-storage'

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
    await client.environment.create({
      data: { id: 'chat-env', name: 'Local', targetProjectId, baseUrl: 'http://127.0.0.1:44081' },
    })
    const requirement = { objective: 'Test guest checkout with a single item', environmentIds: ['chat-env'] }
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
    expect(draft.managedWorkerProvider).toBe('CHATGPT')
    const start = {
      managedChatGptAccountKey: 'a'.repeat(64),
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
    expect(await client.journeyDesign.findFirst({ where: journey })).toMatchObject({ status: 'WAITING' })
    expect(await confirmQualityJourneyDraft(start, client)).toEqual({ ...result, replayed: true })
    expect((await replayConversationTurn(turn, client))?.conversation.id).toBe(conversation.id)
    await expect(
      appendConversationTurn(
        {
          ...scope,
          content: 'What is the latest report?',
          idempotencyKey: randomUUID(),
          plainProviderReply: true,
          reply: { content: 'pending' },
        },
        client,
      ),
    ).rejects.toThrow('Start a new Chat')
    expect(await getLatestConversationJourney(scope, client)).toBe(journey.journeyId)
    expect(await getLatestConversationJourney({ ...scope, targetProjectId: 'other' }, client)).toBeUndefined()
    expect(await openJourneyConversation(journey, client)).toBe(conversation.id)
    expect(await listProjectConversations({ targetProjectId }, client)).toMatchObject([
      { id: conversation.id, journeyId: journey.journeyId },
    ])
    expect((await readJourneyConversation(journey, undefined, client))?.messages[0].content).toBe(turn.content)
    expect(await readJourneyConversation({ ...journey, targetProjectId: 'other' }, undefined, client)).toBeNull()
    expect((await getProjectConversation(scope, client)).confirmedJourneyId).toBe(journey.journeyId)
    expect((await listRecentProjectConversations([targetProjectId], client))[targetProjectId]).toEqual([])
    expect((await listWorkspaceHistory(targetProjectId, 'guest checkout', 1, client)).items).toEqual([
      { id: journey.journeyId, kind: 'journey', title: 'Guest checkout tests', provider: 'CHATGPT' },
    ])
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

it('only groups persisted commentary bound to a managed attempt in the same Journey after reopening SQLite', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'appraise-agent-timeline-'))
  const database = path.join(directory, 'timeline.db')
  await copyMigratedTestDatabase(database)
  const options = { datasources: { db: { url: `file:${database}` } } }
  let client = new PrismaClient(options)
  try {
    const targetProjectId = 'timeline-project'
    await createTargetProjectFixture(client, {
      id: targetProjectId,
      kind: 'LOCAL_WORKSPACE',
      canonicalIdentity: `path:${directory}`,
      canonicalPath: directory,
      fingerprint: 'timeline-fixture',
      displayName: 'Timeline fixture',
    })
    await client.environment.create({
      data: { id: 'chat-env', name: 'Local', targetProjectId, baseUrl: 'http://127.0.0.1:44081' },
    })
    async function newJourney() {
      return (
        await createAppManagedJourney(
          {
            targetProjectId,
            idempotencyKey: randomUUID(),
            requirement: { objective: 'Inspect a synthetic checkout', environmentIds: ['chat-env'] },
          },
          client,
        )
      ).journey
    }
    const primary = await newJourney()
    const other = await newJourney()
    const scope = { targetProjectId, journeyId: primary.journeyId }
    async function attempt(journey: typeof primary, role: 'SCOUT' | 'TEST_SCENARIO_DESIGNER' | 'AUTOMATOR') {
      const id = randomUUID()
      await client.qualityJourneyWorkItem.create({
        data: {
          id,
          role,
          journeyId: journey.journeyId,
          targetProjectId,
          cycleId: journey.activeCycleId,
          currentAttempt: 1,
          inputHash: 'fixture',
          roleContractDigest: 'fixture',
        },
      })
      return (
        await client.qualityJourneyWorkAttempt.create({
          data: {
            id: randomUUID(),
            workItemId: id,
            attempt: 1,
            managedWorkerPoolDispatch: true,
            leaseId: randomUUID(),
            ownerTokenHash: 'fixture',
            leaseExpiresAt: new Date(),
            heartbeatSeconds: 10,
          },
        })
      ).id
    }
    const inspection = await attempt(primary, 'SCOUT')
    const design = await attempt(primary, 'TEST_SCENARIO_DESIGNER')
    const preparation = await attempt(primary, 'AUTOMATOR')
    const foreign = await attempt(other, 'AUTOMATOR')
    await appendJourneyAgentMessage({ ...scope, attemptId: inspection }, 'Observed an inert checkout.', client)
    await appendJourneyAgentMessage({ ...scope, attemptId: inspection }, 'Observed an inert checkout.', client)
    await appendJourneyAgentMessage({ ...scope, attemptId: design }, 'Designed a guest scenario.', client)
    await appendJourneyAgentMessage({ ...scope, attemptId: preparation }, 'Prepared a checkout action.', client)
    await appendJourneyAgentMessage({ ...scope, attemptId: foreign }, 'Foreign attempt must stay out.', client)
    await client.$disconnect()
    client = new PrismaClient(options)
    const reopened = await readJourneyConversation(scope, undefined, client)
    expect(reopened?.messages).toHaveLength(4)
    expect(reopened?.stageMessages.map(message => message.attemptId)).toEqual([inspection, design, preparation])
    expect(reopened?.stageMessages.map(({ stage, content }) => [stage, content])).toEqual([
      ['DISCOVERY', 'Observed an inert checkout.'],
      ['SCENARIO_DESIGN', 'Designed a guest scenario.'],
      ['AUTOMATION', 'Prepared a checkout action.'],
    ])
    expect(await readRecentJourneyAgentMessages(scope, client)).toEqual(reopened?.stageMessages)
    expect((await readJourneyConversation(scope, 4, client))?.stageMessages.map(item => item.stage)).toEqual([
      'DISCOVERY',
      'SCENARIO_DESIGN',
    ])
  } finally {
    await client.$disconnect()
    await rm(directory, { recursive: true, force: true })
  }
})
