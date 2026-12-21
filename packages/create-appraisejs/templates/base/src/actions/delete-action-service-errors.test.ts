import { expect, it, vi } from 'vitest'
import { ServiceError } from '@/services/shared/errors'

const m = vi.hoisted(() => ({
  removeModules: vi.fn(),
  removeGroups: vi.fn(),
  removeLocators: vi.fn(),
  removeTags: vi.fn(),
  removeCases: vi.fn(),
  removeTemplates: vi.fn(),
  removeRuns: vi.fn(),
  revalidate: vi.fn(),
}))
vi.mock('@/lib/active-project', () => ({ requireActiveProjectForMutation: async () => ({ id: 'project-a' }) }))
vi.mock('next/cache', () => ({ revalidatePath: m.revalidate }))
vi.mock('@/services/module/module-service', () => ({ deleteModules: m.removeModules }))
vi.mock('@/services/locator-group/locator-group-service', () => ({ deleteLocatorGroups: m.removeGroups }))
vi.mock('@/services/locator/locator-service', () => ({ deleteLocators: m.removeLocators }))
vi.mock('@/services/tag/tag-service', () => ({ deleteTags: m.removeTags }))
vi.mock('@/services/test-case/test-case-service', () => ({ deleteTestCasesByIds: m.removeCases }))
vi.mock('@/services/template-test-case/template-test-case-service', () => ({
  deleteTemplateTestCases: m.removeTemplates,
}))
vi.mock('@/services/test-run/test-run-service', () => ({ deleteTestRunsByIds: m.removeRuns }))

import { deleteModuleAction } from './modules/module-actions'
import { deleteLocatorGroupAction } from './locator-groups/locator-group-actions'
import { deleteLocatorAction } from './locator/locator-actions'
import { deleteTagAction } from './tags/tag-actions'
import { deleteTestCaseAction } from './test-case/test-case-actions'
import { deleteTemplateTestCaseAction } from './template-test-case/template-test-case-actions'
import { deleteTestRunAction } from './test-run/test-run-actions'

it.each([
  ['ACT-041', deleteModuleAction, m.removeModules],
  ['ACT-031', deleteLocatorGroupAction, m.removeGroups],
  ['ACT-038', deleteLocatorAction, m.removeLocators],
  ['ACT-094', deleteTagAction, m.removeTags],
  ['ACT-108', deleteTestCaseAction, m.removeCases],
  ['ACT-103', deleteTemplateTestCaseAction, m.removeTemplates],
  ['ACT-114', deleteTestRunAction, m.removeRuns],
] as const)('%s maps a scoped service conflict without a raw 500', async (_id, action, remove) => {
  vi.clearAllMocks()
  remove.mockRejectedValueOnce(new ServiceError('fixture conflict', 'CONFLICT', 409))
  const result = await action(['synthetic-id'])
  expect(result).toMatchObject({ status: 409, success: false, error: 'fixture conflict' })
  if ([m.removeModules, m.removeGroups, m.removeLocators, m.removeCases].includes(remove))
    expect(remove).toHaveBeenCalledWith(['synthetic-id'], 'project-a', true)
  else expect(remove).toHaveBeenCalledWith(['synthetic-id'], 'project-a')
  expect(m.revalidate).not.toHaveBeenCalled()
})
