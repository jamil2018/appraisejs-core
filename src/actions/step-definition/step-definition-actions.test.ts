import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  createDraft: vi.fn(),
  createVersionDraft: vi.fn(),
  readDraft: vi.fn(),
  listHumanDrafts: vi.fn(),
  updateDraft: vi.fn(),
  deleteDraft: vi.fn(),
  validateDraft: vi.fn(),
  previewDraft: vi.fn(),
  issueHumanReviewReceipt: vi.fn(),
  publishDraft: vi.fn(),
  deprecateFromHumanUi: vi.fn(),
  readCoordinatorSearch: vi.fn(),
  recordSelectionRejected: vi.fn(),
  listAllReady: vi.fn(),
  read: vi.fn(),
  revalidatePath: vi.fn(),
  findDraft: vi.fn(),
  requireProject: vi.fn(),
}))

vi.mock('@/config/db-config', () => ({ default: { stepDefinitionDraft: { findUnique: mocks.findDraft } } }))
vi.mock('@/lib/active-project', () => ({ requireActiveProjectForMutation: mocks.requireProject }))
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }))
vi.mock('@/services/coordinator/coordinator-step-definition-service', () => ({
  coordinatorStepDefinitionService: {
    read: mocks.readCoordinatorSearch,
    recordSelectionRejected: mocks.recordSelectionRejected,
  },
}))
vi.mock('@/services/step-definition/step-definition-registry-service', async importOriginal => {
  const original = await importOriginal<typeof import('@/services/step-definition/step-definition-registry-service')>()
  return {
    ...original,
    StepDefinitionRegistryService: vi.fn(function Registry() {
      return mocks
    }),
  }
})

import {
  createStepDefinitionDraftAction,
  createStepDefinitionVersionDraftAction,
  compileStepDefinitionDraftArtifactAction,
  deprecateStepDefinitionAction,
  deleteStepDefinitionDraftAction,
  listStepDefinitionDraftsAction,
  publishStepDefinitionDraftAction,
  readStepDefinitionDraftAction,
  rejectReadyStepDefinitionSelectionAction,
  reviewStepDefinitionDraftAction,
  reviseStepDefinitionDraftAction,
  searchReadyStepDefinitionContractsAction,
  listReferencedStepDefinitionOptionsAction,
  listReadyStepDefinitionOptionsAction,
  previewStepDefinitionDraftAction,
  readStepDefinitionDraftArtifactAction,
  saveStepDefinitionDraftArtifactAction,
  validateStepDefinitionDraftAction,
} from './step-definition-actions'
import { StepDefinitionRegistryError } from '@/services/step-definition/step-definition-registry-service'
import { ServiceError } from '@/services/shared/errors'
import {
  builtInStepDefinitions,
  computeStepReferenceHash,
} from '../../../packages/cucumber-runtime/src/step-definitions/index'
import { createHumanStepDraft } from '@/app/(base)/step-definitions/step-definition-draft-helpers'

const draftId = '00000000-0000-4000-8000-000000000001'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.findDraft.mockResolvedValue(null)
  mocks.requireProject.mockResolvedValue({ id: 'project-a' })
})

describe('Step Definition Server Actions', () => {
  it('creates a draft through the registry and invalidates the authoring route', async () => {
    mocks.createDraft.mockResolvedValue({ id: draftId, revision: 1 })

    await expect(createStepDefinitionDraftAction({ identity: { id: 'custom.open' } })).resolves.toMatchObject({
      status: 200,
      success: true,
      data: { id: draftId, revision: 1 },
    })
    expect(mocks.createDraft).toHaveBeenCalledWith({ identity: { id: 'custom.open' } })
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/step-definitions')
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/step-definitions/create')
  })

  it('uses the coordinator ready-definition search through the server action boundary', async () => {
    mocks.readCoordinatorSearch.mockResolvedValue({ body: { matches: [{ step: { id: 'browser.search' } }] } })

    await expect(searchReadyStepDefinitionContractsAction(' search ')).resolves.toMatchObject({
      status: 200,
      success: true,
      data: { matches: [{ step: { id: 'browser.search' } }] },
    })
    expect(mocks.readCoordinatorSearch).toHaveBeenCalledWith(
      ['step-definitions', 'search'],
      new URLSearchParams({ query: 'search', limit: '10', surface: 'human' }),
    )
  })

  it('passes the selected project into the human ready-definition search', async () => {
    mocks.readCoordinatorSearch.mockResolvedValue({ body: { matches: [] } })
    await searchReadyStepDefinitionContractsAction('search', 'project-a')
    expect(mocks.requireProject).toHaveBeenCalledWith('project-a')
    expect(mocks.readCoordinatorSearch).toHaveBeenCalledWith(
      ['step-definitions', 'search'],
      new URLSearchParams({ query: 'search', limit: '10', surface: 'human', target: 'project-a' }),
    )
  })

  it('returns every ready definition to both Test Case and Template Test Case consumers, beyond 100 rows', async () => {
    const rows = builtInStepDefinitions.map(definition => ({
      id: definition.identity.id,
      version: definition.identity.version,
      definitionJson: JSON.stringify(definition),
    }))
    expect(rows.length).toBeGreaterThan(100)
    mocks.listAllReady.mockResolvedValue(rows)

    const result = await listReadyStepDefinitionOptionsAction()

    expect(mocks.listAllReady).toHaveBeenCalledOnce()
    expect(result).toMatchObject({ status: 200, success: true })
    expect((result.data as unknown[]).length).toBe(rows.length)
  })

  it('loads an exact deprecated persisted reference without making it part of the ready list', async () => {
    const readyDefinition = builtInStepDefinitions[0]!
    const deprecatedDefinition = {
      ...readyDefinition,
      identity: { ...readyDefinition.identity, status: 'deprecated' as const },
      lifecycle: { ...readyDefinition.lifecycle, deprecatedReason: 'Replaced by a supported definition.' },
    }
    const reference = {
      id: deprecatedDefinition.identity.id,
      version: deprecatedDefinition.identity.version,
      definitionHash: computeStepReferenceHash(deprecatedDefinition),
    }
    mocks.read.mockResolvedValue({
      id: reference.id,
      version: reference.version,
      definitionJson: JSON.stringify(deprecatedDefinition),
    })

    const result = await listReferencedStepDefinitionOptionsAction([reference])
    expect(result).toMatchObject({
      status: 200,
      success: true,
      data: [expect.objectContaining({ reference, title: deprecatedDefinition.intent.title })],
    })
    expect(mocks.read).toHaveBeenCalledWith(reference.id, reference.version)
    expect(mocks.listAllReady).not.toHaveBeenCalled()
  })

  it('records a bounded human selection rejection through the coordinator boundary', async () => {
    mocks.recordSelectionRejected.mockResolvedValue({ recorded: true })

    await expect(
      rejectReadyStepDefinitionSelectionAction({
        step: { id: 'browser.search', version: '1' },
        reason: 'overlap',
      }),
    ).resolves.toMatchObject({ status: 200, success: true, data: { recorded: true } })
    expect(mocks.recordSelectionRejected).toHaveBeenCalledWith({
      surface: 'human',
      step: { id: 'browser.search', version: '1' },
      reason: 'overlap',
    })
  })

  it('rejects malformed adapter inputs before calling the registry', async () => {
    await expect(readStepDefinitionDraftAction('not-a-draft-id')).resolves.toMatchObject({
      status: 400,
      success: false,
      error: 'Invalid Step Definition request.',
    })
    expect(mocks.readDraft).not.toHaveBeenCalled()
  })

  it('passes optimistic revisions to revise and delete operations', async () => {
    const definition = createHumanStepDraft()
    mocks.updateDraft.mockResolvedValue({ id: draftId, revision: 3 })
    mocks.deleteDraft.mockResolvedValue(undefined)

    await reviseStepDefinitionDraftAction({ draftId, expectedRevision: 2, definition })
    await deleteStepDefinitionDraftAction({ draftId, expectedRevision: 3 })

    expect(mocks.updateDraft).toHaveBeenCalledWith(draftId, 2, definition)
    expect(mocks.deleteDraft).toHaveBeenCalledWith(draftId, 3)
  })

  it('lists resumable human drafts through the action boundary', async () => {
    const draft = {
      id: draftId,
      proposedStepId: 'custom.open',
      proposedVersion: '2',
      revision: 3,
      title: 'Open a page',
      updatedAt: '2026-07-26T00:00:00.000Z',
    }
    mocks.listHumanDrafts.mockResolvedValue([draft])

    await expect(listStepDefinitionDraftsAction()).resolves.toMatchObject({
      status: 200,
      success: true,
      data: [draft],
    })
    expect(mocks.listHumanDrafts).toHaveBeenCalledWith(undefined)
  })

  it('scopes project proposals and ready options to the active project', async () => {
    mocks.listHumanDrafts.mockResolvedValue([])
    mocks.listAllReady.mockResolvedValue([])
    await listStepDefinitionDraftsAction('project-a')
    await listReadyStepDefinitionOptionsAction('project-a')
    expect(mocks.requireProject).toHaveBeenCalledWith('project-a')
    expect(mocks.listHumanDrafts).toHaveBeenCalledWith('project-a')
    expect(mocks.listAllReady).toHaveBeenCalledWith('project-a')
  })

  it('keeps agent provenance when a bound proposal is revised from the human editor', async () => {
    const agent = {
      ...createHumanStepDraft(),
      provenance: {
        creationMethod: 'agent-command' as const,
        createdBy: 'coordinator',
        createdAt: '2026-12-28T00:00:00.000Z',
      },
    }
    const edited = {
      ...agent,
      intent: { ...agent.intent, title: 'Edited step' },
      provenance: { ...agent.provenance, createdBy: 'changed' },
    }
    mocks.findDraft.mockResolvedValue({ targetProjectId: 'project-a' })
    mocks.readDraft.mockResolvedValue({ definition: agent })
    mocks.updateDraft.mockResolvedValue({ id: draftId, revision: 2 })

    await reviseStepDefinitionDraftAction({ draftId, expectedRevision: 1, definition: edited })

    expect(mocks.requireProject).toHaveBeenCalledWith('project-a')
    expect(mocks.updateDraft).toHaveBeenCalledWith(draftId, 1, { ...edited, provenance: agent.provenance })
  })

  it('checks the active project before every bound draft operation', async () => {
    mocks.findDraft.mockResolvedValue({ targetProjectId: 'project-a' })
    mocks.requireProject.mockRejectedValue(new ServiceError('Select the proposal project.', 'CONFLICT', 409))
    const calls = [
      () => readStepDefinitionDraftAction(draftId),
      () => reviseStepDefinitionDraftAction({ draftId, expectedRevision: 1, definition: createHumanStepDraft() }),
      () => deleteStepDefinitionDraftAction({ draftId, expectedRevision: 1 }),
      () => validateStepDefinitionDraftAction(draftId),
      () => previewStepDefinitionDraftAction(draftId),
      () => readStepDefinitionDraftArtifactAction(draftId),
      () => saveStepDefinitionDraftArtifactAction({ draftId, expectedRevision: 1, artifact: {} }),
      () => compileStepDefinitionDraftArtifactAction({ draftId, expectedRevision: 1 }),
      () => reviewStepDefinitionDraftAction({ draftId, expectedRevision: 1 }),
      () => publishStepDefinitionDraftAction({ draftId, expectedRevision: 1 }),
    ]
    for (const call of calls) {
      await expect(call()).resolves.toMatchObject({ status: 409, success: false })
    }
    expect(mocks.requireProject).toHaveBeenCalledTimes(calls.length)
    expect(mocks.readDraft).not.toHaveBeenCalled()
    expect(mocks.updateDraft).not.toHaveBeenCalled()
    expect(mocks.deleteDraft).not.toHaveBeenCalled()
    expect(mocks.publishDraft).not.toHaveBeenCalled()
  })

  it('creates immutable successor drafts and deprecates ready versions with human authority', async () => {
    mocks.createVersionDraft.mockResolvedValue({ id: draftId, revision: 1 })
    mocks.deprecateFromHumanUi.mockResolvedValue({ receiptHash: 'sha256:receipt' })

    await createStepDefinitionVersionDraftAction({
      stepId: 'custom.open',
      version: '1',
      newVersion: '2',
    })
    await deprecateStepDefinitionAction({
      stepId: 'custom.open',
      version: '1',
      reason: 'Use version 2.',
    })

    expect(mocks.createVersionDraft).toHaveBeenCalledWith({
      stepId: 'custom.open',
      version: '1',
      newVersion: '2',
      createdBy: 'local-user',
    })
    expect(mocks.deprecateFromHumanUi).toHaveBeenCalledWith({
      stepId: 'custom.open',
      version: '1',
      reason: 'Use version 2.',
    })
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/step-definitions')
  })

  it('maps stale registry revisions to a conflict envelope', async () => {
    mocks.issueHumanReviewReceipt.mockRejectedValue(
      new StepDefinitionRegistryError('stale_revision', 'The draft changed before review.'),
    )

    await expect(reviewStepDefinitionDraftAction({ draftId, expectedRevision: 1 })).resolves.toMatchObject({
      status: 409,
      success: false,
      error: 'The draft changed before review.',
    })
  })

  it('binds publication to the exact draft revision while deriving conformance evidence server-side', async () => {
    mocks.publishDraft.mockResolvedValue({ receiptHash: 'sha256:receipt' })

    await publishStepDefinitionDraftAction({ draftId, expectedRevision: 4 })

    expect(mocks.publishDraft).toHaveBeenCalledWith({
      draftId,
      expectedRevision: 4,
    })
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/step-definitions/create')
  })
})
