import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PrismaClient } from '@prisma/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as grok from '@/services/provider-connection/cursor-connection-service'
import { hashQualityJourneyRequirement } from '@/lib/quality-journey'
import { copyMigratedTestDatabase, createTargetProjectFixture } from '@/test/migrated-test-database'
import {
  archiveQualityJourneyDraft,
  confirmQualityJourneyDraft,
  copyQualityJourneyBriefToDraft,
  createQualityJourneyDraft,
  getQualityJourneyDraft,
  saveQualityJourneyDraft,
  restoreQualityJourneyDraft,
} from './quality-journey-draft-service'
import { grokJourneyMatches } from './grok-journey-binding'
import { createAppManagedJourney, createQualityJourney } from './quality-journey-service'

const workspaces: string[] = []

afterEach(async () => {
  await Promise.all(workspaces.splice(0).map(workspace => fs.rm(workspace, { recursive: true, force: true })))
})

async function fixture() {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'appraise-quality-journey-draft-'))
  workspaces.push(workspace)
  const databasePath = path.join(workspace, 'appraise.db')
  await copyMigratedTestDatabase(databasePath)
  const client = new PrismaClient({ datasources: { db: { url: `file:${databasePath}` } } })
  await createTargetProjectFixture(client, {
    id: 'draft-project',
    kind: 'LOCAL_WORKSPACE',
    canonicalIdentity: `path:${workspace}`,
    canonicalPath: workspace,
    displayName: 'Draft fixture',
    fingerprint: `sha256:${'a'.repeat(64)}`,
  })
  await client.environment.create({
    data: {
      id: 'draft-environment',
      targetProjectId: 'draft-project',
      name: 'Staging',
      baseUrl: 'https://example.test',
    },
  })
  return client
}

describe('Quality Journey drafts', () => {
  it('pauses before sensitive access, rejects stale decisions and binds sharing to one page and provider', async () => {
    const client = await fixture()
    try {
      const targetProjectId = 'draft-project'
      const requirement = {
        objective: 'Check https://example.test/account/settings',
        environmentIds: ['draft-environment'],
      }
      const { draft } = await createQualityJourneyDraft(
        { targetProjectId, requirement, idempotencyKey: 'privacy', managedWorkerProvider: 'CLAUDE_CODE' },
        client,
      )
      const { journeyId } = await confirmQualityJourneyDraft(
        {
          targetProjectId,
          draftId: draft.id,
          expectedVersion: draft.version,
          expectedDraftHash: draft.draftHash,
          requirementHash: hashQualityJourneyRequirement(requirement),
          hostingMode: 'APP_SERVER_LOCAL_V1',
        },
        client,
      )
      const journey = await client.qualityJourney.findUniqueOrThrow({ where: { id: journeyId } })
      const { readJourneyDesigner, saveJourneyDesigner } = await import('./journey-design-service')
      const { pendingBrowserPage } = await import('./analysis-browser-grant')
      const scope = { journeyId, targetProjectId }
      const view = await readJourneyDesigner(scope, client)
      expect(view?.permission?.page).toBe('https://example.test/account/settings')
      const input = { ...scope, expectedStateHash: journey.stateHash, version: view!.version }
      const command = { type: 'allowPage' as const, fingerprint: view!.permission!.fingerprint }
      await expect(
        saveJourneyDesigner({ ...input, command: { ...command, fingerprint: 'sha256:' + 'a'.repeat(64) } }, client),
      ).rejects.toThrow()
      expect((await readJourneyDesigner(scope, client))?.permission).toEqual(view!.permission)
      await saveJourneyDesigner({ ...input, command }, client)
      expect((await readJourneyDesigner(scope, client))?.permission).toBeUndefined()
      await expect(saveJourneyDesigner({ ...input, command }, client)).rejects.toThrow()
      const row = await client.qualityJourney.findUniqueOrThrow({ where: { id: scope.journeyId } })
      expect(await pendingBrowserPage(client, scope, row, '/billing')).toBeDefined()
      expect(await pendingBrowserPage(client, scope, { ...row, managedWorkerProvider: 'OTHER' })).toBeDefined()
      expect(await client.qualityJourneyWorkAttempt.count()).toBe(0)
    } finally {
      await client.$disconnect()
    }
  })

  it('requires a single eligible environment even for a direct start and never duplicates its grant', async () => {
    const client = await fixture()
    try {
      const start = (environmentIds?: string[], objective = 'Check inventory') =>
        createAppManagedJourney(
          { targetProjectId: 'draft-project', idempotencyKey: 'direct', requirement: { objective, environmentIds } },
          client,
        )
      const ids = ['draft-environment']
      const other = await client.environment.create({
        data: { targetProjectId: 'draft-project', name: 'Other', baseUrl: 'http://127.0.0.1:44112' },
      })
      for (const selection of [undefined, [...ids, other.id]]) {
        await expect(start(selection)).rejects.toMatchObject({
          code: 'VALIDATION',
          message: 'Select one environment for browser exploration.',
        })
      }
      await expect(start(ids, 'Check https://other.test/inventory')).rejects.toThrow(/selected environment/)
      await client.environment.update({ where: { id: ids[0] }, data: { archivedAt: new Date() } })
      await expect(start(ids)).rejects.toThrow(/active environment/)
      expect(await client.qualityJourney.count()).toBe(0)
      await client.environment.update({ where: { id: ids[0] }, data: { archivedAt: null } })
      await start(ids)
      await expect(start(ids)).resolves.toMatchObject({ replayed: true })
      const records = await client.qualityJourneyArtifact.findMany({ where: { kind: 'ANALYSIS_BROWSER_GRANT' } })
      expect(records).toHaveLength(1)
      expect(JSON.parse(records[0].artifactJson).body).toMatchObject({
        environmentId: ids[0],
        recheck: true,
        baseUrl: 'https://example.test/',
      })
    } finally {
      await client.$disconnect()
    }
  })
  it('binds browser permission only to this start, brief and selected environment version', async () => {
    const client = await fixture()
    const targetProjectId = 'draft-project'
    try {
      const requirement = { objective: 'Check search', environmentIds: ['draft-environment'] }
      const { draft } = await createQualityJourneyDraft(
        { targetProjectId, requirement, idempotencyKey: 'start-browser', managedWorkerProvider: 'CLAUDE_CODE' },
        client,
      )
      const request = {
        targetProjectId,
        draftId: draft.id,
        expectedVersion: draft.version,
        expectedDraftHash: draft.draftHash,
        requirementHash: hashQualityJourneyRequirement(requirement),
        hostingMode: 'APP_SERVER_LOCAL_V1' as const,
      }
      const browserGrant = { environmentId: 'draft-environment', baseUrl: 'https://example.test/', scopeVersion: 1 }
      for (const override of [
        { scopeVersion: 2 },
        { environmentId: 'other' },
        { baseUrl: 'https://elsewhere.test/' },
      ]) {
        await expect(
          confirmQualityJourneyDraft({ ...request, browserGrant: { ...browserGrant, ...override } }, client),
        ).rejects.toMatchObject({ code: expect.stringMatching(/CONFLICT|VALIDATION/) })
      }
      expect(await client.qualityJourney.count()).toBe(0)
      const result = await confirmQualityJourneyDraft({ ...request, browserGrant }, client)
      await expect(confirmQualityJourneyDraft({ ...request, browserGrant }, client)).resolves.toMatchObject({
        replayed: true,
        journeyId: result.journeyId,
      })
      await expect(confirmQualityJourneyDraft(request, client)).rejects.toMatchObject({ code: 'CONFLICT' })
      expect(await client.qualityJourneyArtifact.count({ where: { kind: 'ANALYSIS_BROWSER_GRANT' } })).toBe(1)
      const copy = await copyQualityJourneyBriefToDraft(
        { targetProjectId, journeyId: result.journeyId, idempotencyKey: 'copy-browser' },
        client,
      )
      expect(copy.draft.requirement).not.toHaveProperty('browserGrant')
    } finally {
      await client.$disconnect()
    }
  })
  it('restores model and effort through draft review, confirmation, copy, and explicit reset', async () => {
    const client = await fixture()
    try {
      const targetProjectId = 'draft-project'
      const requirement = { objective: 'Check guest checkout', environmentIds: ['draft-environment'] }
      const original = await createQualityJourneyDraft(
        {
          targetProjectId,
          idempotencyKey: 'selected-worker',
          requirement,
          managedWorkerProvider: 'CLAUDE_CODE',
          managedWorkerModel: 'sonnet',
          managedWorkerEffort: 'high',
        },
        client,
      )
      expect(original.draft).toMatchObject({ managedWorkerModel: 'sonnet', managedWorkerEffort: 'high' })
      await expect(
        createQualityJourneyDraft(
          {
            targetProjectId,
            idempotencyKey: 'selected-worker',
            requirement,
            managedWorkerProvider: 'CLAUDE_CODE',
            managedWorkerModel: 'opus',
            managedWorkerEffort: 'high',
          },
          client,
        ),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
      const changed = await saveQualityJourneyDraft(
        {
          draftId: original.draft.id,
          targetProjectId,
          expectedVersion: original.draft.version,
          requirement,
          currentStep: 0,
          managedWorkerModel: 'opus',
          managedWorkerEffort: 'low',
        },
        client,
      )
      expect(changed.draftHash).not.toBe(original.draft.draftHash)
      expect(await getQualityJourneyDraft({ draftId: changed.id, targetProjectId }, client)).toMatchObject({
        managedWorkerModel: 'opus',
        managedWorkerEffort: 'low',
      })
      const confirmed = await confirmQualityJourneyDraft(
        {
          draftId: changed.id,
          targetProjectId,
          expectedVersion: changed.version,
          expectedDraftHash: changed.draftHash,
          requirementHash: hashQualityJourneyRequirement(requirement),
        },
        client,
      )
      expect(await client.qualityJourney.findUniqueOrThrow({ where: { id: confirmed.journeyId } })).toMatchObject({
        managedWorkerProvider: 'CLAUDE_CODE',
        managedWorkerModel: 'opus',
        managedWorkerEffort: 'low',
      })
      const copied = await copyQualityJourneyBriefToDraft(
        {
          journeyId: confirmed.journeyId,
          targetProjectId,
          idempotencyKey: 'copy-selected',
        },
        client,
      )
      expect(copied.draft).toMatchObject({ managedWorkerModel: 'opus', managedWorkerEffort: 'low' })
      const cursorCopy = await copyQualityJourneyBriefToDraft(
        {
          targetProjectId,
          journeyId: confirmed.journeyId,
          idempotencyKey: 'copy-to-cursor',
          guidedCopyProvider: 'CURSOR',
        },
        client,
      )
      expect(cursorCopy.draft).toMatchObject({
        managedWorkerProvider: 'CURSOR',
        managedWorkerModel: undefined,
        managedWorkerEffort: undefined,
      })

      const reset = await saveQualityJourneyDraft(
        {
          draftId: copied.draft.id,
          targetProjectId,
          expectedVersion: copied.draft.version,
          requirement,
          currentStep: 0,
          managedWorkerModel: null,
          managedWorkerEffort: null,
        },
        client,
      )
      expect(reset).toMatchObject({ managedWorkerModel: undefined, managedWorkerEffort: undefined })
      await expect(
        createQualityJourneyDraft(
          {
            targetProjectId,
            idempotencyKey: 'invalid-model',
            requirement,
            managedWorkerProvider: 'CODEX',
            managedWorkerModel: 'opus',
          },
          client,
        ),
      ).rejects.toMatchObject({ code: 'VALIDATION' })
    } finally {
      await client.$disconnect()
    }
  })

  it('binds the selected Claude Code worker to one confirmed Journey and rejects stale provider choices', async () => {
    const client = await fixture()
    try {
      const requirement = { objective: 'Check checkout', environmentIds: ['draft-environment'] }
      const created = await createQualityJourneyDraft(
        {
          targetProjectId: 'draft-project',
          idempotencyKey: 'claude-worker',
          requirement,
          managedWorkerProvider: 'CLAUDE_CODE',
        },
        client,
      )
      expect(created.draft.managedWorkerProvider).toBe('CLAUDE_CODE')
      await expect(
        createQualityJourneyDraft(
          {
            targetProjectId: 'draft-project',
            idempotencyKey: 'claude-worker',
            requirement,
            managedWorkerProvider: 'CODEX',
          },
          client,
        ),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
      const changed = await saveQualityJourneyDraft(
        {
          draftId: created.draft.id,
          targetProjectId: 'draft-project',
          expectedVersion: created.draft.version,
          requirement,
          currentStep: 0,
          managedWorkerProvider: 'CODEX',
        },
        client,
      )
      expect(changed.draftHash).not.toBe(created.draft.draftHash)
      await expect(
        confirmQualityJourneyDraft(
          {
            draftId: created.draft.id,
            targetProjectId: 'draft-project',
            expectedVersion: created.draft.version,
            expectedDraftHash: created.draft.draftHash,
            requirementHash: hashQualityJourneyRequirement(requirement),
          },
          client,
        ),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
      const selected = await saveQualityJourneyDraft(
        {
          draftId: changed.id,
          targetProjectId: 'draft-project',
          expectedVersion: changed.version,
          requirement,
          currentStep: 0,
          managedWorkerProvider: 'CLAUDE_CODE',
        },
        client,
      )
      const confirmation = {
        draftId: selected.id,
        targetProjectId: 'draft-project',
        expectedVersion: selected.version,
        expectedDraftHash: selected.draftHash,
        requirementHash: hashQualityJourneyRequirement(requirement),
      }
      const confirmed = await confirmQualityJourneyDraft(confirmation, client)
      expect(await confirmQualityJourneyDraft(confirmation, client)).toEqual({
        replayed: true,
        journeyId: confirmed.journeyId,
      })
      expect(await client.qualityJourney.findUniqueOrThrow({ where: { id: confirmed.journeyId } })).toMatchObject({
        managedWorkerProvider: 'CLAUDE_CODE',
      })
      expect(await client.qualityJourney.count()).toBe(1)
    } finally {
      await client.$disconnect()
    }
  })

  it('confirms one Grok Build Journey with its selected model and replays the exact draft confirmation', async () => {
    const client = await fixture()
    const account = vi.spyOn(grok, 'cursorAccountFingerprint').mockReturnValue(undefined)
    try {
      const requirement = { objective: 'Check guest checkout', environmentIds: ['draft-environment'] }
      const { draft } = await createQualityJourneyDraft(
        {
          targetProjectId: 'draft-project',
          idempotencyKey: 'cursor-worker',
          requirement,
          managedWorkerProvider: 'CURSOR',
          managedWorkerModel: 'composer-2',
        },
        client,
      )
      const confirmation = {
        draftId: draft.id,
        targetProjectId: 'draft-project',
        expectedVersion: draft.version,
        expectedDraftHash: draft.draftHash,
        requirementHash: hashQualityJourneyRequirement(requirement),
      }
      await expect(confirmQualityJourneyDraft(confirmation, client)).rejects.toThrow(/Connect Grok Build/)
      expect(await client.qualityJourney.count()).toBe(0)
      account.mockReturnValue('a'.repeat(64))
      const confirmed = await confirmQualityJourneyDraft(confirmation, client)
      const scope = { journeyId: confirmed.journeyId, targetProjectId: confirmation.targetProjectId }
      expect(await grokJourneyMatches(client, scope)).toBe(true)
      expect(await grokJourneyMatches(client, scope, 'b'.repeat(64))).toBe(false)
      expect(await confirmQualityJourneyDraft(confirmation, client)).toEqual({
        replayed: true,
        journeyId: confirmed.journeyId,
      })
      expect(await client.qualityJourney.findUniqueOrThrow({ where: { id: confirmed.journeyId } })).toMatchObject({
        managedWorkerProvider: 'CURSOR',
        managedWorkerModel: 'composer-2',
      })
      expect(await client.qualityJourney.count()).toBe(1)
    } finally {
      account.mockRestore()
      await client.$disconnect()
    }
  })

  it('refuses to adopt a preexisting Codex Journey with the same confirmation key', async () => {
    const client = await fixture()
    try {
      const targetProjectId = 'draft-project'
      const requirement = { objective: 'Check checkout', environmentIds: ['draft-environment'] }
      const { draft } = await createQualityJourneyDraft(
        { targetProjectId, requirement, idempotencyKey: 'claude-draft', managedWorkerProvider: 'CLAUDE_CODE' },
        client,
      )
      const existing = await createAppManagedJourney(
        { targetProjectId, requirement, idempotencyKey: `draft-confirm:${draft.id}` },
        client,
      )
      await expect(
        confirmQualityJourneyDraft(
          {
            targetProjectId,
            draftId: draft.id,
            expectedVersion: draft.version,
            expectedDraftHash: draft.draftHash,
            requirementHash: hashQualityJourneyRequirement(requirement),
          },
          client,
        ),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
      expect(
        await client.qualityJourney.findUniqueOrThrow({ where: { id: existing.journey.journeyId } }),
      ).toMatchObject({
        managedWorkerProvider: 'CODEX',
        stage: 'INTAKE',
      })
      expect(await getQualityJourneyDraft({ draftId: draft.id, targetProjectId }, client)).toMatchObject({
        status: 'ACTIVE',
      })
    } finally {
      await client.$disconnect()
    }
  })

  it('uses scoped optimistic saves and confirms the exact saved brief only once', async () => {
    const client = await fixture()
    try {
      const created = await createQualityJourneyDraft(
        {
          targetProjectId: 'draft-project',
          idempotencyKey: 'first-meaningful-edit',
          requirement: { objective: 'Checkout' },
        },
        client,
      )
      const requirement = {
        objective: 'Checkout',
        coverageRigor: 'STANDARD' as const,
        testDimensions: ['FUNCTIONAL' as const],
        includedScope: ['Order submission'],
        environmentIds: ['draft-environment'],
        desiredEvidenceSignals: ['Order ID'],
      }
      const saved = await saveQualityJourneyDraft(
        {
          draftId: created.draft.id,
          targetProjectId: 'draft-project',
          expectedVersion: created.draft.version,
          requirement,
          currentStep: 3,
        },
        client,
      )
      await expect(
        saveQualityJourneyDraft(
          {
            draftId: created.draft.id,
            targetProjectId: 'draft-project',
            expectedVersion: created.draft.version,
            requirement,
            currentStep: 3,
          },
          client,
        ),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
      const departedWrite = {
        draftId: created.draft.id,
        targetProjectId: 'draft-project',
        expectedVersion: created.draft.version,
        requirement,
        currentStep: 3,
        recoverCommittedSave: true,
      }
      await expect(saveQualityJourneyDraft(departedWrite, client)).resolves.toMatchObject({
        id: saved.id,
        version: saved.version,
        draftHash: saved.draftHash,
      })
      await expect(saveQualityJourneyDraft({ ...departedWrite, currentStep: 2 }, client)).rejects.toMatchObject({
        code: 'CONFLICT',
      })
      const confirmed = await confirmQualityJourneyDraft(
        {
          draftId: saved.id,
          targetProjectId: 'draft-project',
          expectedVersion: saved.version,
          expectedDraftHash: saved.draftHash,
          requirementHash: hashQualityJourneyRequirement(requirement),
        },
        client,
      )
      const replay = await confirmQualityJourneyDraft(
        {
          draftId: saved.id,
          targetProjectId: 'draft-project',
          expectedVersion: saved.version,
          expectedDraftHash: saved.draftHash,
          requirementHash: hashQualityJourneyRequirement(requirement),
        },
        client,
      )
      expect(replay).toEqual({ replayed: true, journeyId: confirmed.journeyId })
      await expect(
        client.qualityJourney.findUniqueOrThrow({ where: { id: confirmed.journeyId } }),
      ).resolves.toMatchObject({ hostingMode: 'APP_SERVER_LOCAL_V1' })
      expect(
        await getQualityJourneyDraft({ draftId: saved.id, targetProjectId: 'draft-project' }, client),
      ).toMatchObject({
        status: 'CONFIRMED',
        confirmedJourneyId: confirmed.journeyId,
      })
      expect(await client.qualityJourney.count({ where: { targetProjectId: 'draft-project' } })).toBe(1)
    } finally {
      await client.$disconnect()
    }
  })

  it('confirms a brief and binds required exploration without inventing structured intent', async () => {
    const client = await fixture()
    try {
      const requirement = { objective: 'Check checkout and payment failures.', environmentIds: ['draft-environment'] }
      const { draft } = await createQualityJourneyDraft(
        {
          targetProjectId: 'draft-project',
          idempotencyKey: 'free-text-start',
          requirement,
        },
        client,
      )
      const input = {
        draftId: draft.id,
        targetProjectId: 'draft-project',
        expectedVersion: draft.version,
        expectedDraftHash: draft.draftHash,
        requirementHash: hashQualityJourneyRequirement(requirement),
      }
      const confirmed = await confirmQualityJourneyDraft(input, client)
      const journey = await client.qualityJourney.findUniqueOrThrow({ where: { id: confirmed.journeyId } })
      expect(journey).toMatchObject({ hostingMode: 'APP_SERVER_LOCAL_V1', stage: 'ANALYSIS' })
      const revision = await client.qualityJourneyRevision.findFirstOrThrow({ where: { journeyId: journey.id } })
      expect(JSON.parse(revision.contentJson)).toEqual(requirement)
      expect(await confirmQualityJourneyDraft(input, client)).toEqual({ replayed: true, journeyId: journey.id })
      expect(await client.journeyDesign.findMany()).toMatchObject([
        { journeyId: journey.id, targetProjectId: input.targetProjectId, status: 'WAITING', version: 0 },
      ])
      expect(await client.qualityJourneyArtifact.count({ where: { kind: 'ANALYSIS_BROWSER_GRANT' } })).toBe(1)
      await expect(
        confirmQualityJourneyDraft({ ...input, requirementHash: `sha256:${'f'.repeat(64)}` }, client),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
      expect(await client.qualityJourney.count()).toBe(1)
    } finally {
      await client.$disconnect()
    }
  })

  it('rolls back Journey creation when the draft confirmation cannot commit after submission', async () => {
    const client = await fixture()
    try {
      const created = await createQualityJourneyDraft(
        {
          targetProjectId: 'draft-project',
          idempotencyKey: 'rollback-confirmation',
          requirement: { objective: 'Checkout' },
        },
        client,
      )
      const requirement = {
        objective: 'Checkout',
        coverageRigor: 'STANDARD' as const,
        testDimensions: ['FUNCTIONAL' as const],
        includedScope: ['Order submission'],
        environmentIds: ['draft-environment'],
        desiredEvidenceSignals: ['Order ID'],
      }
      const saved = await saveQualityJourneyDraft(
        {
          draftId: created.draft.id,
          targetProjectId: 'draft-project',
          expectedVersion: 1,
          requirement,
          currentStep: 3,
        },
        client,
      )
      await client.$executeRawUnsafe(`
        CREATE TRIGGER "QualityJourneyDraft_force_confirmation_rollback"
        BEFORE UPDATE OF "status" ON "QualityJourneyDraft"
        WHEN NEW."status" = 'CONFIRMED'
        BEGIN SELECT RAISE(ABORT, 'forced confirmation rollback after submission'); END;
      `)

      await expect(
        confirmQualityJourneyDraft(
          {
            draftId: saved.id,
            targetProjectId: 'draft-project',
            expectedVersion: saved.version,
            expectedDraftHash: saved.draftHash,
            requirementHash: hashQualityJourneyRequirement(requirement),
          },
          client,
        ),
      ).rejects.toThrow()
      expect(await client.qualityJourney.count({ where: { targetProjectId: 'draft-project' } })).toBe(0)
      expect(await client.qualityJourneyCommand.count()).toBe(0)
      expect(await client.journeyDesign.count()).toBe(0)
      expect(
        await getQualityJourneyDraft({ draftId: saved.id, targetProjectId: 'draft-project' }, client),
      ).toMatchObject({
        status: 'ACTIVE',
        version: saved.version,
        draftHash: saved.draftHash,
      })
    } finally {
      await client.$disconnect()
    }
  }, 60_000)

  it('permits exactly one confirmation when two clients submit the same saved draft', async () => {
    const firstClient = await fixture()
    const target = await firstClient.targetProject.findUniqueOrThrow({ where: { id: 'draft-project' } })
    const secondClient = new PrismaClient({
      datasources: { db: { url: `file:${path.join(target.canonicalPath!, 'appraise.db')}` } },
    })
    try {
      const created = await createQualityJourneyDraft(
        {
          targetProjectId: 'draft-project',
          idempotencyKey: 'confirmation-race',
          requirement: { objective: 'Checkout' },
        },
        firstClient,
      )
      const requirement = {
        objective: 'Checkout',
        coverageRigor: 'STANDARD' as const,
        testDimensions: ['FUNCTIONAL' as const],
        includedScope: ['Order submission'],
        environmentIds: ['draft-environment'],
        desiredEvidenceSignals: ['Order ID'],
      }
      const saved = await saveQualityJourneyDraft(
        {
          draftId: created.draft.id,
          targetProjectId: 'draft-project',
          expectedVersion: 1,
          requirement,
          currentStep: 3,
        },
        firstClient,
      )
      const input = {
        draftId: saved.id,
        targetProjectId: 'draft-project',
        expectedVersion: saved.version,
        expectedDraftHash: saved.draftHash,
        requirementHash: hashQualityJourneyRequirement(requirement),
      }
      const outcomes = await Promise.allSettled([
        confirmQualityJourneyDraft(input, firstClient),
        confirmQualityJourneyDraft(input, secondClient),
      ])

      expect(outcomes.filter(outcome => outcome.status === 'fulfilled')).toHaveLength(2)
      expect(outcomes.filter(outcome => outcome.status === 'rejected')).toHaveLength(0)
      expect(outcomes.map(outcome => (outcome.status === 'fulfilled' ? outcome.value.replayed : null)).sort()).toEqual([
        false,
        true,
      ])
      expect(await firstClient.qualityJourney.count({ where: { targetProjectId: 'draft-project' } })).toBe(1)
      expect(await firstClient.qualityJourneyDraft.count({ where: { status: 'CONFIRMED' } })).toBe(1)
    } finally {
      await Promise.all([firstClient.$disconnect(), secondClient.$disconnect()])
    }
  }, 60_000)

  it('rejects the later concurrent save and keeps the winning save in order', async () => {
    const firstClient = await fixture()
    const target = await firstClient.targetProject.findUniqueOrThrow({ where: { id: 'draft-project' } })
    const secondClient = new PrismaClient({
      datasources: { db: { url: `file:${path.join(target.canonicalPath!, 'appraise.db')}` } },
    })
    try {
      const created = await createQualityJourneyDraft(
        { targetProjectId: 'draft-project', idempotencyKey: 'save-race', requirement: { objective: 'Original' } },
        firstClient,
      )
      const outcomes = await Promise.allSettled([
        saveQualityJourneyDraft(
          {
            draftId: created.draft.id,
            targetProjectId: 'draft-project',
            expectedVersion: 1,
            requirement: { objective: 'First save' },
            currentStep: 0,
          },
          firstClient,
        ),
        saveQualityJourneyDraft(
          {
            draftId: created.draft.id,
            targetProjectId: 'draft-project',
            expectedVersion: 1,
            requirement: { objective: 'Second save' },
            currentStep: 0,
          },
          secondClient,
        ),
      ])
      const saved = outcomes.find(
        (outcome): outcome is PromiseFulfilledResult<Awaited<ReturnType<typeof saveQualityJourneyDraft>>> =>
          outcome.status === 'fulfilled',
      )

      expect(saved).toBeDefined()
      expect(outcomes.filter(outcome => outcome.status === 'rejected')).toHaveLength(1)
      expect(saved!.value).toMatchObject({ version: 2 })
      expect(
        await getQualityJourneyDraft({ draftId: created.draft.id, targetProjectId: 'draft-project' }, firstClient),
      ).toMatchObject({ version: 2, requirement: { objective: saved!.value.requirement.objective } })
    } finally {
      await Promise.all([firstClient.$disconnect(), secondClient.$disconnect()])
    }
  }, 60_000)

  it('copies an immutable brief without creating follow-up lineage', async () => {
    const client = await fixture()
    try {
      const journey = await createQualityJourney(
        {
          targetProjectId: 'draft-project',
          idempotencyKey: 'source-journey',
          requirement: { objective: 'Copy this brief', includedScope: ['Checkout'] },
        },
        client,
      )
      const copied = await copyQualityJourneyBriefToDraft(
        { targetProjectId: 'draft-project', journeyId: journey.journey.journeyId, idempotencyKey: 'copy-one' },
        client,
      )
      expect(copied.draft).toMatchObject({
        requirement: { objective: 'Copy this brief', includedScope: ['Checkout'] },
        predecessorJourneyId: undefined,
      })
    } finally {
      await client.$disconnect()
    }
  })

  it('replays concurrent creation, prevents cross-project writes, and preserves archive/restore hashes', async () => {
    const client = await fixture()
    try {
      const input = {
        targetProjectId: 'draft-project',
        idempotencyKey: 'racing-create',
        requirement: { objective: 'Race' },
      }
      const [first, second] = await Promise.all([
        createQualityJourneyDraft(input, client),
        createQualityJourneyDraft(input, client),
      ])
      expect([first.replayed, second.replayed].filter(Boolean)).toHaveLength(1)
      const archived = await archiveQualityJourneyDraft(
        { draftId: first.draft.id, targetProjectId: 'draft-project', expectedVersion: first.draft.version },
        client,
      )
      const restored = await restoreQualityJourneyDraft(
        { draftId: archived.id, targetProjectId: 'draft-project', expectedVersion: archived.version },
        client,
      )
      expect(restored).toMatchObject({ status: 'ACTIVE', version: archived.version + 1 })
      expect(restored.draftHash).not.toBe(archived.draftHash)
      await expect(
        saveQualityJourneyDraft(
          {
            draftId: restored.id,
            targetProjectId: 'other-project',
            expectedVersion: restored.version,
            requirement: { objective: 'Nope' },
            currentStep: 0,
          },
          client,
        ),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' })
    } finally {
      await client.$disconnect()
    }
  })
})
