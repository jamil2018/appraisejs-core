import { expect, it, vi } from 'vitest'
import { ServiceError } from '@/services/shared/errors'

const project = vi.hoisted(() => vi.fn())
const readChoices = vi.hoisted(() => vi.fn())

vi.mock('@/lib/active-project', () => ({ requireActiveProject: project }))
vi.mock('@/services/coordinator/app-managed-journey-provider-cache', () => ({
  readCurrentManagedJourneyProviderChoices: readChoices,
}))

import { GET } from './route'

it('returns the current provider snapshot in the requested workspace with no HTTP caching', async () => {
  project.mockResolvedValue({ id: 'project-a' })
  const choices = { readiness: {}, availableModels: {}, refreshing: true }
  readChoices.mockReturnValue(choices)
  const response = await GET(
    new Request(
      'http://localhost/api/quality-journeys/provider-choices?project=project-a&returnTo=/quality-journeys/new',
    ),
  )

  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('private, no-store')
  expect(await response.json()).toEqual(choices)
  expect(project).toHaveBeenCalledWith('project-a')
  expect(readChoices).toHaveBeenCalledWith({ targetProjectId: 'project-a', returnTo: '/quality-journeys/new' })
})

it('rejects missing or mismatched workspaces before returning provider metadata', async () => {
  readChoices.mockClear()
  project.mockResolvedValue({ id: 'project-b' })
  const malformed = await GET(new Request('http://localhost/api/quality-journeys/provider-choices'))
  const mismatched = await GET(new Request('http://localhost/api/quality-journeys/provider-choices?project=project-a'))

  expect(malformed.status).toBe(400)
  expect(mismatched.status).toBe(404)
  expect(malformed.headers.get('Cache-Control')).toBe('private, no-store')
  expect(mismatched.headers.get('Cache-Control')).toBe('private, no-store')
  expect(readChoices).not.toHaveBeenCalled()
})

it('keeps a scoped service refusal private and uncached', async () => {
  project.mockRejectedValue(new ServiceError('private provider detail', 'CONFLICT', 409))
  const response = await GET(new Request('http://localhost/api/quality-journeys/provider-choices?project=project-a'))
  expect(response.status).toBe(409)
  expect(response.headers.get('Cache-Control')).toBe('private, no-store')
  expect(await response.text()).toBe('')
})
