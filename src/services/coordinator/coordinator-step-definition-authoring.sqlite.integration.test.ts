import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PrismaClient } from '@prisma/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { copyMigratedTestDatabase, createTargetProjectFixture } from '@/test/migrated-test-database'
import { definition } from '@/services/step-definition/step-definition.test-fixture'
import { StepDefinitionRegistryService } from '@/services/step-definition/step-definition-registry-service'

const state = vi.hoisted(() => ({ client: null as PrismaClient | null }))
vi.mock('@/config/db-config', () => ({
  default: new Proxy({}, { get: (_target, key) => Reflect.get(state.client!, key, state.client) }),
}))
import { coordinatorStepDefinitionService as service } from './coordinator-step-definition-service'

const target = '00000000-0000-4000-8000-000000000089'
const drafts = ['step-definitions', 'drafts']
let directory: string
let registry: StepDefinitionRegistryService
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'step-proposal-'))
  const file = join(directory, 'db.sqlite')
  await copyMigratedTestDatabase(file)
  state.client = new PrismaClient({ datasources: { db: { url: 'file:' + file } } })
  await createTargetProjectFixture(state.client, {
    id: target,
    kind: 'LOCAL_WORKSPACE',
    canonicalIdentity: 'path:' + directory,
    canonicalPath: directory,
    displayName: 'Receipt tests',
    fingerprint: 'sha256:' + 'a'.repeat(64),
  })
  registry = new StepDefinitionRegistryService(state.client)
})
afterEach(async () => {
  await state.client?.$disconnect()
  state.client = null
  await rm(directory, { recursive: true, force: true })
})

async function search() {
  const result = await service.read(['step-definitions', 'search'], new URLSearchParams({ target, query: 'wait' }))
  return result.body as { reuseEvidence: Record<string, unknown>; matches: unknown[] }
}

it('carries a project proposal from coordinator search through local review to ready discovery', async () => {
  const step = definition('custom.receipt.delay', 'I wait for the receipt for {timeout} ms')
  step.provenance.creationMethod = 'agent-command'
  const initial = await search()
  const reuseEvidence = { ...initial.reuseEvidence, reuseJustification: 'The receipt needs a dedicated wait sentence.' }
  const created = await service.write(drafts, { target, reuseEvidence, definition: step })
  expect(created.status).toBe(201)
  const { id } = created.body as { id: string }
  expect(created.body).toMatchObject({
    revision: 1,
    reviewPath: '/step-definitions/drafts/' + id + '?project=' + target,
  })
  expect(await registry.listHumanDrafts(target)).toMatchObject([{ id, targetProjectId: target, agentProposal: true }])
  expect((await search()).matches).toEqual([])
  const draft = await service.read([...drafts, id], new URLSearchParams({ target }))
  expect(draft.body).toMatchObject({ definition: { provenance: { createdBy: 'coordinator' } } })
  step.intent.title = 'Wait for receipt'
  const request = { target, definition: step, expectedRevision: 1 }
  const revised = await service.write([...drafts, id, 'update'], request)
  expect(revised.body).toMatchObject({ revision: 2 })
  await expect(service.write([...drafts, id, 'update'], request)).rejects.toMatchObject({ code: 'CONFLICT' })
  const current = { target, expectedRevision: 2 }
  const validation = await service.write([...drafts, id, 'validate'], current)
  expect(validation.body).toMatchObject({ valid: true })
  const preview = await service.write([...drafts, id, 'preview'], current)
  expect(preview.body).toMatchObject({ draftHash: (revised.body as { draftHash: string }).draftHash })
  await registry.issueHumanReviewReceipt(id, 2)
  await registry.publishDraft({ draftId: id, expectedRevision: 2, conformanceRunId: 'receipt-wait' })
  expect((await search()).matches).toMatchObject([{ step: { id: step.identity.id, version: '1' } }])
  expect(
    (await service.read(['step-definitions', 'definitions', step.identity.id, '1'], new URLSearchParams({ target })))
      .body,
  ).toMatchObject({ title: step.intent.title })
  expect(await registry.listHumanDrafts(target)).toEqual([])
  expect(
    await state.client!.projectResourceOwnership.findFirst({ where: { entityId: step.identity.id } }),
  ).toMatchObject({ targetProjectId: target })

  const other = '00000000-0000-4000-8000-000000000001'
  const successor = await registry.createVersionDraft({
    stepId: step.identity.id,
    version: '1',
    newVersion: '2',
    createdBy: 'local-user',
    targetProjectId: target,
  })
  expect(successor.targetProjectId).toBe(target)
  expect(await registry.listHumanDrafts(other)).toEqual([])
  expect(await registry.listHumanDrafts(target)).toMatchObject([{ id: successor.id, proposedVersion: '2' }])
  const human = (await registry.readDraft(successor.id)).definition as typeof step
  human.human.signature = 'I wait for the printed receipt for {timeout} ms'
  const edit = await registry.updateDraft(successor.id, 1, human)
  await registry.issueHumanReviewReceipt(edit.id, edit.revision)
  await registry.publishDraft({
    draftId: edit.id,
    expectedRevision: edit.revision,
    conformanceRunId: 'receipt-printed',
  })
  expect((await registry.listReadyForSearch(target)).map(row => row.version).sort()).toEqual(['1', '2'])
  expect(await registry.listReadyForSearch(other)).toEqual([])
})
