import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PrismaClient } from '@prisma/client'
import { Children, isValidElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'

import { requestConversationExecution } from '@/services/conversation/conversation-execution-service'
import { copyMigratedTestDatabase } from '@/test/migrated-test-database'
import { seedPreparedJourneyExecution } from '@/test/prepared-journey-execution-fixture'
import { AutomationMaterializationStatus } from './automation-materialization-status'
import { ChatRunRequest } from './chat-run-request'
import { readJourneyChatFocus } from './journey-chat-focus'

const fixture = vi.hoisted(() => ({ db: undefined as PrismaClient | undefined }))
vi.mock('@/config/db-config', () => ({
  get default() {
    return fixture.db
  },
}))

it.each(['valid', 'missing'] as const)(
  'opens the saved Journey workbench with %s frozen evidence',
  async evidence => {
    const workspace = await mkdtemp(join(tmpdir(), 'appraise-journey-focus-'))
    const database = join(workspace, 'appraise.db')
    await copyMigratedTestDatabase(database)
    const db = new PrismaClient({ datasources: { db: { url: `file:${database}?connection_limit=1` } } })
    fixture.db = db
    try {
      const { journeyId, stateHash } = await seedPreparedJourneyExecution(db, workspace, {
        consentFixture: true,
        consentArtifactFault: evidence === 'missing' ? 'missing' : undefined,
        managed: true,
        label: 'Guest checkout',
      })
      const projectId = 'target-execution'
      const conversationId = '1fd145bd-dc85-49fa-9593-3671bdc47e59'
      await db.projectConversation.create({
        data: { id: conversationId, targetProjectId: projectId, title: 'Guest checkout', nextOrdinal: 2 },
      })
      await db.projectConversationMessage.create({
        data: {
          conversationId,
          ordinal: 1,
          role: 'USER',
          content: 'Check guest checkout',
          contextJson: JSON.stringify({ kind: 'QUALITY_JOURNEY', id: journeyId, title: 'Guest checkout' }),
          turnId: 'turn-1',
        },
      })

      const view = await readJourneyChatFocus({ projectId, journeyId, savedConversationId: conversationId })
      expect(view?.observation.stage).toBe('AUTOMATION')
      if (!isValidElement<{ children: React.ReactNode }>(view?.card)) throw new Error('Expected workbench cards')
      const cards = Children.toArray(view.card.props.children).filter(isValidElement)
      const status = cards.find(card => card.type === AutomationMaterializationStatus)
      expect(status).toBeDefined()
      const markup = renderToStaticMarkup(status)
      expect(cards.some(card => card.type === ChatRunRequest)).toBe(evidence === 'valid')
      expect(markup).toContain(`${evidence === 'valid' ? 1 : 0} of 1 approved scenarios ready to run.`)
      if (evidence === 'valid') {
        const embedded = await readJourneyChatFocus({
          projectId,
          journeyId,
          savedConversationId: conversationId,
          showPreparationStatus: false,
        })
        if (!isValidElement<{ children: React.ReactNode }>(embedded?.card)) throw new Error('Expected embedded cards')
        const embeddedCards = Children.toArray(embedded.card.props.children).filter(isValidElement)
        expect(embeddedCards.some(card => card.type === AutomationMaterializationStatus)).toBe(false)
        expect(embeddedCards.filter(card => card.type === ChatRunRequest)).toHaveLength(1)
      }
      if (evidence === 'missing') {
        expect(markup).toContain('New preparation is required.')
        expect(markup).toContain('Review the approved scenarios')
        expect(markup).toContain('/quality-journeys/new?project=target-execution')
        await expect(
          requestConversationExecution(
            {
              targetProjectId: projectId,
              journeyId,
              conversationId,
              expectedStateHash: stateHash,
              environmentId: 'environment-execution',
              browserEngine: 'CHROMIUM',
            },
            db,
          ),
        ).rejects.toMatchObject({ code: 'CONFLICT' })
      }
      expect(await db.qualityJourneyExecutionConsent.count()).toBe(0)
      expect(await db.testRun.count()).toBe(0)
    } finally {
      fixture.db = undefined
      await db.$disconnect()
      await rm(workspace, { recursive: true, force: true })
    }
  },
  120_000,
)
