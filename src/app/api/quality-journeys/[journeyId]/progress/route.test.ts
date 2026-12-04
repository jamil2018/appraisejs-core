import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ requireProject: vi.fn(), readSnapshot: vi.fn() }))

vi.mock('@/lib/active-project', () => ({ requireActiveProject: mocks.requireProject }))
vi.mock('@/services/coordinator/quality-journey-query-service', () => ({
  getQualityJourneyStatusSnapshot: mocks.readSnapshot,
}))

import { ServiceError } from '@/services/shared/errors'
import { GET } from './route'

const params = Promise.resolve({ journeyId: 'journey-1' })
const request = (project?: string) =>
  new Request(`http://localhost/api/quality-journeys/journey-1/progress${project ? `?project=${project}` : ''}`)

beforeEach(() => {
  vi.resetAllMocks()
  mocks.requireProject.mockResolvedValue({ id: 'project-1' })
})

describe('Journey progress stream', () => {
  it('requires the exact project and keeps missing Journeys out of the stream', async () => {
    expect((await GET(request(), { params })).status).toBe(400)
    expect((await GET(request('project-2'), { params })).status).toBe(404)
    expect(mocks.readSnapshot).not.toHaveBeenCalled()
    mocks.readSnapshot.mockRejectedValue(new ServiceError('Private details.', 'NOT_FOUND'))
    const response = await GET(request('project-1'), { params })
    expect(response.status).toBe(404)
    expect(await response.text()).toBe('')
  })

  it('sends the project-scoped status as an event and closes for a finished Journey', async () => {
    const snapshot = {
      targetProjectId: 'project-1',
      journeyId: 'journey-1',
      lifecycle: { status: 'CLOSED' },
      closed: true,
    }
    mocks.readSnapshot.mockResolvedValue(snapshot)
    const response = await GET(request('project-1'), { params })
    expect(mocks.readSnapshot).toHaveBeenCalledExactlyOnceWith({ journeyId: 'journey-1', targetProjectId: 'project-1' })
    expect(response.headers.get('Content-Type')).toContain('text/event-stream')
    expect(response.headers.get('Cache-Control')).toContain('private, no-store')
    expect(await response.text()).toBe(`data: ${JSON.stringify(snapshot)}\n\n`)
  })
  it('delivers a newer confirmed state while a Journey is active', async () => {
    mocks.readSnapshot
      .mockResolvedValueOnce({ journeyId: 'journey-1', lifecycle: { status: 'ACTIVE' }, runtimeStatus: 'QUEUED' })
      .mockResolvedValueOnce({ journeyId: 'journey-1', lifecycle: { status: 'PAUSED' }, runtimeStatus: 'RECOVERY' })

    const response = await GET(request('project-1'), { params })
    const events = await response.text()
    expect(events).toContain('"runtimeStatus":"QUEUED"')
    expect(events).toContain('"status":"PAUSED"')
    expect(mocks.readSnapshot).toHaveBeenCalledTimes(2)
  })
})
