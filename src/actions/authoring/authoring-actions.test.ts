import { beforeEach, expect, it, vi } from 'vitest'
import { publishReviewedScenarioDraft } from './authoring-actions'
import { ServiceError } from '@/services/shared/errors'

const mocks = vi.hoisted(() => ({
  project: vi.fn(),
  publish: vi.fn(),
  revalidate: vi.fn(),
}))
vi.mock('@/lib/active-project', () => ({ requireActiveProjectForMutation: mocks.project }))
vi.mock('@/services/authoring/scenario-draft-service', () => ({
  persistScenarioDraft: vi.fn(),
  publishManualScenarioDraft: mocks.publish,
}))
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidate }))

const request = {
  projectId: 'project-a',
  draftId: '00000000-0000-4000-8000-000000000001',
  draftVersion: 1,
  suiteId: 'suite-a',
  requestId: '00000000-0000-4000-8000-000000000002',
  reviewHash: 'a'.repeat(64),
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.project.mockResolvedValue({ id: request.projectId })
  mocks.publish.mockResolvedValue({ caseId: 'case-a', version: 1 })
})

it('publishes only a validated selection in the active project and refreshes Authoring and cases', async () => {
  await expect(publishReviewedScenarioDraft(request)).resolves.toEqual({ caseId: 'case-a', version: 1 })
  expect(mocks.project).toHaveBeenCalledWith(request.projectId)
  expect(mocks.publish).toHaveBeenCalledWith(request)
  expect(mocks.revalidate).toHaveBeenCalledWith('/authoring')
  expect(mocks.revalidate).toHaveBeenCalledWith('/test-cases')
})

it('refuses malformed or stale input without publication', async () => {
  expect(await publishReviewedScenarioDraft({ ...request, reviewHash: 'bad' })).toHaveProperty('error')
  expect(mocks.publish).not.toHaveBeenCalled()
  mocks.publish.mockRejectedValue(new ServiceError('The saved review changed.', 'CONFLICT', 409))
  expect(await publishReviewedScenarioDraft(request)).toEqual({ error: 'The saved review changed.' })
  expect(mocks.revalidate).not.toHaveBeenCalled()
})
