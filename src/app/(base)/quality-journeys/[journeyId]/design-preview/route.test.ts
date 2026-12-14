import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GET } from './route'

const mocks = vi.hoisted(() => ({ project: vi.fn(), read: vi.fn() }))
vi.mock('@/lib/active-project', () => ({ requireActiveProject: mocks.project }))
vi.mock('@/services/coordinator/journey-design-service', () => ({ readJourneyDesigner: mocks.read }))

function preview(project = 'current') {
  return GET(new Request('http://localhost/quality-journeys/id/design-preview?project=' + project), {
    params: Promise.resolve({ journeyId: 'id' }),
  })
}
describe('design preview', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.project.mockResolvedValue({ id: 'current' })
  })
  it('rejects missing and conflicting project scope before reading observations', async () => {
    expect((await preview('')).status).toBe(400)
    expect((await preview('other')).status).toBe(404)
    expect(mocks.read).not.toHaveBeenCalled()
  })
  it('withholds other designer inputs and past states from the live preview', async () => {
    const observation = { route: '/explore', complete: true, tree: [] }
    const checkpoint = { operation: 'navigate', status: 'DONE' }
    mocks.read.mockResolvedValue({
      status: 'RUNNING',
      version: 5,
      observations: [{ route: '/earlier' }, observation],
      checkpoints: [checkpoint],
      questions: [{ note: 'private note' }],
      probes: [{ query: 'private query' }],
    })
    const result = await preview()
    expect(mocks.read).toHaveBeenCalledWith({ journeyId: 'id', targetProjectId: 'current' })
    expect(result.headers.get('cache-control')).toContain('no-store')
    expect(await result.json()).toEqual({
      projectId: 'current',
      journeyId: 'id',
      version: 5,
      status: 'RUNNING',
      observation,
      checkpoint,
    })
  })
  it('exposes only the status and version of a finished session and hides unselected sessions', async () => {
    mocks.read
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ status: 'READY', version: 7, questions: [{ note: 'prior' }] })
    expect((await preview()).status).toBe(404)
    expect(await (await preview()).json()).toEqual({
      projectId: 'current',
      journeyId: 'id',
      version: 7,
      status: 'READY',
    })
  })
})
