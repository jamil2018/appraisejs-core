import { beforeEach, expect, it, vi } from 'vitest'
import { ServiceError } from '@/services/shared/errors'

const mocks = vi.hoisted(() => ({ project: vi.fn(), export: vi.fn() }))
vi.mock('@/lib/active-project', () => ({ requireActiveProject: mocks.project }))
vi.mock('@/services/coordinator/quality-journey-artifact-library-service', () => ({
  exportQualityJourney: mocks.export,
}))

import { GET } from './route'

const params = Promise.resolve({ journeyId: 'journey-a' })
const request = (project?: string) =>
  new Request(
    `http://localhost/quality-journeys/journey-a/artifacts/export${project === undefined ? '' : `?project=${project}`}`,
  )

beforeEach(() => {
  vi.resetAllMocks()
  mocks.project.mockResolvedValue({ id: 'project-a' })
})

it('returns the selected Journey artifact with exact JSON attachment headers', async () => {
  const artifact = { journey: { id: 'journey-a' }, artifacts: [{ entryId: 'entry-a' }], contentHash: 'synthetic' }
  mocks.export.mockResolvedValue(artifact)
  const response = await GET(request('project-a'), { params })
  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8')
  expect(response.headers.get('content-disposition')).toBe('attachment; filename="quality-journey-journey-a.json"')
  expect(response.headers.get('cache-control')).toContain('no-store')
  expect(await response.json()).toEqual(artifact)
  expect(mocks.export).toHaveBeenCalledExactlyOnceWith({ journeyId: 'journey-a', targetProjectId: 'project-a' })
})

it('rejects missing or invalid scope before reading protected artifacts', async () => {
  for (const response of [
    await GET(request(), { params }),
    await GET(request('bad project'), { params }),
    await GET(request('project-a'), { params: Promise.resolve({ journeyId: '../bad' }) }),
  ]) {
    expect(response.status).toBe(400)
    expect(response.headers.get('cache-control')).toContain('no-store')
    expect(await response.text()).toBe('')
  }
  expect(mocks.project).not.toHaveBeenCalled()
  expect(mocks.export).not.toHaveBeenCalled()
})

it('returns bounded no-store responses for a conflicting project and missing Journey', async () => {
  mocks.project.mockResolvedValueOnce({ id: 'project-b' })
  const foreign = await GET(request('project-a'), { params })
  expect(foreign.status).toBe(404)
  expect(foreign.headers.get('cache-control')).toContain('no-store')
  expect(await foreign.text()).toBe('')
  expect(mocks.export).not.toHaveBeenCalled()

  mocks.project.mockRejectedValueOnce(new ServiceError('private project name', 'VALIDATION', 400))
  const missingProject = await GET(request('project-a'), { params })
  expect(missingProject.status).toBe(400)
  expect(await missingProject.text()).toBe('')

  mocks.export.mockRejectedValueOnce(new ServiceError('private Journey details', 'NOT_FOUND', 404))
  const missingJourney = await GET(request('project-a'), { params })
  expect(missingJourney.status).toBe(404)
  expect(missingJourney.headers.get('cache-control')).toContain('no-store')
  expect(await missingJourney.text()).toBe('')
})
