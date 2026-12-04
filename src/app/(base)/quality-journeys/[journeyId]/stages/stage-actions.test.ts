import { expect, it, vi } from 'vitest'
import { previewStageAction, publishStageAction, pinStageAction } from './stage-actions'

const mocks = vi.hoisted(() => ({
  publish: vi.fn(),
  pin: vi.fn(),
  preview: vi.fn(),
  active: vi.fn(async () => ({ id: 'current' })),
}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/active-project', () => ({ requireActiveProjectForMutation: mocks.active }))
vi.mock('@/services/coordinator/journey-stage-registry', () => ({
  pinJourneyStage: mocks.pin,
  publishJourneyStage: mocks.publish,
  previewJourneyStageForPublication: mocks.preview,
}))

it('checks active scope for preview, publication and pin requests', async () => {
  const definition = {
    title: 'QA review',
    insertionPoint: 'AFTER_RESULTS',
    behavior: { kind: 'EVIDENCE_REVIEW', input: 'RUN_EVIDENCE', output: 'FINDING' },
    presentation: { layout: 'SUMMARY' },
  }
  const preview = { projectId: 'other', definition, fixture: 'RESULT_FAILED' }
  const publish = { ...preview, stageKey: 'release', expectedVersion: 0, previewHash: 'hash' }
  const pin = { projectId: 'other', journeyId: 'j', stageVersionId: 'v', definitionHash: 'hash' }
  expect(await previewStageAction(preview)).toMatchObject({ ok: false })
  expect(await publishStageAction(publish)).toMatchObject({ ok: false })
  expect(await pinStageAction(pin)).toMatchObject({ ok: false })
  expect(mocks.preview).not.toHaveBeenCalled()
  expect(mocks.publish).not.toHaveBeenCalled()
  expect(mocks.pin).not.toHaveBeenCalled()
  expect(await pinStageAction({ ...pin, projectId: 'current' })).toMatchObject({ ok: true })
  expect(mocks.active).toHaveBeenCalledWith()
  expect(mocks.pin).toHaveBeenCalledWith({
    journeyId: 'j',
    stageVersionId: 'v',
    definitionHash: 'hash',
    targetProjectId: 'current',
  })
})
