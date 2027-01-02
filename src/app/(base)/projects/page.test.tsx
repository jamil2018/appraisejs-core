import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  redirect: vi.fn(),
  readActiveProjectCookie: vi.fn(),
  listTargetProjects: vi.fn(),
  readCurrentManagedJourneyProviderChoices: vi.fn(),
  listLatestAgentPreflightReceipts: vi.fn(),
}))

vi.mock('next/navigation', () => ({ redirect: mocks.redirect }))
vi.mock('@/lib/active-project', () => ({ readActiveProjectCookie: mocks.readActiveProjectCookie }))
vi.mock('@/services/target-project/target-project-service', () => ({
  listTargetProjects: mocks.listTargetProjects,
}))
vi.mock('@/services/coordinator/app-managed-journey-provider-cache', () => ({
  readCurrentManagedJourneyProviderChoices: mocks.readCurrentManagedJourneyProviderChoices,
}))
vi.mock('@/services/agent-preflight/agent-preflight-service', () => ({
  listLatestAgentPreflightReceipts: mocks.listLatestAgentPreflightReceipts,
}))
vi.mock('./project-management', () => ({ default: () => null }))

import ProjectsPage from './page'

const projects = [
  { id: 'older', displayName: 'Older', lastDetectedAt: new Date('2026-01-01') },
  { id: 'recent', displayName: 'Recent', lastDetectedAt: new Date('2026-02-01') },
]

describe('Projects page routing', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.listTargetProjects.mockResolvedValue(projects)
    mocks.readActiveProjectCookie.mockResolvedValue('older')
    mocks.redirect.mockImplementation(() => {
      throw new Error('redirected')
    })
  })

  it('opens the last selected project when revisiting Projects', async () => {
    await expect(ProjectsPage({ searchParams: Promise.resolve({}) })).rejects.toThrow('redirected')
    expect(mocks.redirect).toHaveBeenCalledWith('/quality-journeys/new?project=older')
  })

  it('uses a valid explicit project and preserves a safe return destination', async () => {
    await expect(
      ProjectsPage({
        searchParams: Promise.resolve({
          project: 'recent',
          selectProject: 'required',
          returnTo: '/conversations/new?history=all',
        }),
      }),
    ).rejects.toThrow('redirected')
    expect(mocks.redirect).toHaveBeenCalledWith('/conversations/new?history=all&project=recent')
  })

  it('falls back to the most recently detected project if the selection is missing', async () => {
    mocks.readActiveProjectCookie.mockResolvedValue(undefined)
    await expect(ProjectsPage({ searchParams: Promise.resolve({}) })).rejects.toThrow('redirected')
    expect(mocks.redirect).toHaveBeenCalledWith('/quality-journeys/new?project=recent')
  })

  it('shows the first project setup when no projects exist', async () => {
    mocks.listTargetProjects.mockResolvedValue([])
    mocks.readCurrentManagedJourneyProviderChoices.mockResolvedValue({ readiness: {}, refreshing: false })
    const page = await ProjectsPage({ searchParams: Promise.resolve({}) })
    expect(page).toBeTruthy()
    expect(mocks.redirect).not.toHaveBeenCalled()
  })
})
