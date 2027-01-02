import { beforeEach, expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({
  workflow: vi.fn(),
  refresh: vi.fn(),
  connect: vi.fn(),
  commit: vi.fn(),
  preview: vi.fn(),
  account: vi.fn(),
}))
vi.mock('next/cache', () => ({ revalidatePath: mocks.refresh }))
vi.mock('@/lib/active-project', () => ({ requireActiveProjectForMutation: async () => ({ id: 'selected' }) }))
vi.mock('@/services/automation-repository/publication', () => ({
  setWorkflow: mocks.workflow,
  connect: mocks.connect,
  commitPublication: mocks.commit,
  reviewPublication: mocks.preview,
}))
vi.mock('@/services/automation-repository/github', () => ({ listGithub: mocks.account }))
vi.mock('@/services/github-setup/preferences', () => ({ privateGithubDirectory: vi.fn() }))
import { saveWorkflow, saveDestination, githubProjects, publishAutomation, previewAutomation } from './actions'

const hash = 'a'.repeat(64)
beforeEach(() => vi.clearAllMocks())
it('checks the request project before any access', async () => {
  expect(await githubProjects('other')).toMatchObject({ success: false, status: 409 })
  expect(await saveDestination('other', 'new', null)).toMatchObject({ success: false })
  expect(mocks.account).not.toHaveBeenCalled()
  expect(mocks.connect).not.toHaveBeenCalled()
})
it('rejects malformed submission and hides unexpected errors', async () => {
  expect(await publishAutomation('selected', 'new', 'missing', 'test')).toMatchObject({ status: 400 })
  expect(await publishAutomation('selected', 'new', hash, 'first\nsecond')).toMatchObject({ status: 400 })
  expect(mocks.commit).not.toHaveBeenCalled()
  mocks.preview.mockRejectedValueOnce(new Error('private data'))
  expect(JSON.stringify(await previewAutomation('selected', 'new'))).not.toContain('private data')
  expect(mocks.refresh).not.toHaveBeenCalled()
})
it('forwards reviewed context and refreshes affected pages after success', async () => {
  mocks.commit.mockResolvedValueOnce({ revision: 'updated' })
  expect(await publishAutomation('selected', 'old', hash, 'Publish')).toMatchObject({
    success: true,
    data: { revision: 'updated' },
  })
  expect(mocks.commit).toHaveBeenCalledWith({ id: 'selected' }, 'old', hash, 'Publish')
  expect(mocks.refresh).toHaveBeenCalledWith('/collaboration/changes')
  expect(mocks.refresh).toHaveBeenCalledWith('/collaboration/repository')
})

it('saves the workflow preference only for the active connection', async () => {
  expect(await saveWorkflow('other', 'new', true)).toMatchObject({ success: false })
  expect(await saveWorkflow('selected', 'new', 'true' as unknown as boolean)).toMatchObject({ status: 400 })
  expect(mocks.workflow).not.toHaveBeenCalled()
  await saveWorkflow('selected', 'old', true)
  expect(mocks.workflow).toHaveBeenCalledWith({ id: 'selected' }, 'old', true)
  expect(mocks.refresh).toHaveBeenCalledWith('/settings/project')
})
