import { beforeEach, expect, it, vi } from 'vitest'
import { readProjectMemoryAction } from './read'

const mocks = vi.hoisted(() => ({ active: vi.fn(), profile: vi.fn(), lookup: vi.fn() }))
vi.mock('@/lib/active-project', () => ({ requireActiveProjectForMutation: mocks.active }))
vi.mock('@/services/provider-connection/chatgpt-connection-service', () => ({
  chatGptConnection: { readLookupProfile: mocks.profile },
  isChatGptConnectionSupported: () => true,
}))
vi.mock('@/services/project-memory/read', () => ({ readProjectMemory: mocks.lookup }))

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubEnv('APPRAISE_PROJECT_MEMORY_PILOT', '1')
  mocks.active.mockResolvedValue({ id: 'active' })
  mocks.profile.mockResolvedValue({ key: 'local' })
  mocks.lookup.mockResolvedValue({ facts: [], limited: false })
  return () => vi.unstubAllEnvs()
})

it('does not read project or account data when disabled', async () => {
  vi.stubEnv('APPRAISE_PROJECT_MEMORY_PILOT', '0')
  expect(await readProjectMemoryAction('active')).toHaveProperty('error')
  expect(mocks.active).not.toHaveBeenCalled()
  expect(mocks.profile).not.toHaveBeenCalled()
})
it('refuses mismatched page scope and discards a response on account changes', async () => {
  expect(await readProjectMemoryAction('other')).toHaveProperty('error')
  expect(mocks.lookup).not.toHaveBeenCalled()
  mocks.profile.mockResolvedValueOnce({ key: 'earlier' })
  expect(await readProjectMemoryAction('active')).toHaveProperty('error')
  expect(mocks.lookup).toHaveBeenCalledWith({ projectId: 'active', accountKey: 'earlier' })
})
