import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  definitions: vi.fn(),
  locators: vi.fn(),
  locatorGroups: vi.fn(),
  environments: vi.fn(),
  modules: vi.fn(),
}))

vi.mock('@/actions/step-definition/step-definition-actions', () => ({
  listReadyStepDefinitionOptionsAction: mocks.definitions,
}))
vi.mock('@/actions/locator/locator-actions', () => ({ getAllLocatorsAction: mocks.locators }))
vi.mock('@/actions/locator-groups/locator-group-actions', () => ({ getAllLocatorGroupsAction: mocks.locatorGroups }))
vi.mock('@/actions/environments/environment-actions', () => ({ getAllEnvironmentsAction: mocks.environments }))
vi.mock('@/actions/modules/module-actions', () => ({ getAllModulesAction: mocks.modules }))

import { loadCreateTemplateTestCasePageData } from './create-template-test-case-page-data'

beforeEach(() => {
  vi.clearAllMocks()
  for (const action of Object.values(mocks)) action.mockResolvedValue({ data: [] })
})

describe('Template Test Case creation resources', () => {
  it('loads ready Step Definitions for the selected project', async () => {
    await expect(loadCreateTemplateTestCasePageData('project-a')).resolves.toMatchObject({ status: 'success' })
    expect(mocks.definitions).toHaveBeenCalledWith('project-a')
  })
})
