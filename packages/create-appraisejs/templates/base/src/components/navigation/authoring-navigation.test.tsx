// @vitest-environment jsdom

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, it, vi } from 'vitest'

import AuthoringNavigation from './authoring-navigation'

const { getModules, removeModule, replace, refresh } = vi.hoisted(() => ({
  getModules: vi.fn(),
  removeModule: vi.fn(),
  replace: vi.fn(),
  refresh: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  usePathname: () => '/authoring',
  useSearchParams: () => new URLSearchParams('project=project-a&module=child&view=suites'),
  useRouter: () => ({ replace, refresh }),
}))
vi.mock('@/actions/authoring/authoring-actions', () => ({ getAuthoringNavigation: getModules }))
vi.mock('@/actions/modules/module-actions', () => ({ deleteModuleAction: removeModule }))
vi.mock('@/hooks/use-toast', () => ({ toast: vi.fn() }))

const modules = [
  { id: 'parent', label: 'Parent', name: 'Parent', scenarioCount: 0, suites: [] },
  { id: 'child', label: 'Parent / Child', name: 'Child', scenarioCount: 0, suites: [] },
]

beforeEach(() => {
  vi.resetAllMocks()
  getModules.mockResolvedValue(modules)
})

it('opens the scoped edit form from a filtered row and requires confirmation before deleting', async () => {
  const user = userEvent.setup()
  render(<AuthoringNavigation projectId="project-a" />)
  await user.type(await screen.findByRole('searchbox', { name: 'Find a module or suite' }), 'parent')
  const edit = screen.getByRole('link', { name: 'Edit module Parent' })
  const url = new URL(edit.getAttribute('href')!, 'http://appraise.local')
  expect(url.pathname).toBe('/modules/modify/parent')
  expect(url.searchParams.get('project')).toBe('project-a')
  expect(url.searchParams.get('back')).toBe('/authoring?project=project-a&module=child&view=suites')

  await user.click(screen.getByRole('button', { name: 'Delete module Parent' }))
  const dialog = screen.getByRole('dialog', { name: 'Delete module' })
  expect(dialog).toHaveTextContent('Delete “Parent”?')
  await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
  expect(removeModule).not.toHaveBeenCalled()
})

it('reloads the module tree after deleting and leaves a removed descendant view', async () => {
  const user = userEvent.setup()
  getModules.mockResolvedValueOnce(modules).mockResolvedValueOnce([])
  removeModule.mockResolvedValue({ status: 200, success: true })
  render(<AuthoringNavigation projectId="project-a" />)

  await user.click(await screen.findByRole('button', { name: 'Delete module Parent' }))
  await user.click(
    within(screen.getByRole('dialog', { name: 'Delete module' })).getByRole('button', { name: 'Delete' }),
  )

  await waitFor(() => expect(replace).toHaveBeenCalledWith('/authoring?project=project-a'))
  expect(removeModule).toHaveBeenCalledWith(['parent'], 'project-a')
  expect(screen.queryByRole('button', { name: 'Delete module Parent / Child' })).not.toBeInTheDocument()
  expect(refresh).not.toHaveBeenCalled()
})

it('reopens the last module list for the same project while refreshing and stays empty for another project', async () => {
  const { unmount } = render(<AuthoringNavigation projectId="workspace-reopen" />)
  expect(await screen.findByRole('button', { name: 'Parent' })).toBeVisible()
  unmount()

  let refreshed!: (value: typeof modules) => void
  getModules.mockImplementationOnce(() => new Promise(resolve => (refreshed = resolve)))
  const reopened = render(<AuthoringNavigation projectId="workspace-reopen" />)
  expect(screen.getByRole('button', { name: 'Parent' })).toBeVisible()
  expect(screen.queryByText('Loading modules…')).not.toBeInTheDocument()
  refreshed([])
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Parent' })).not.toBeInTheDocument())
  reopened.unmount()

  getModules.mockImplementationOnce(() => new Promise(() => {}))
  render(<AuthoringNavigation projectId="different-workspace" />)
  expect(screen.getByText('Loading modules…')).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Parent' })).not.toBeInTheDocument()
})
