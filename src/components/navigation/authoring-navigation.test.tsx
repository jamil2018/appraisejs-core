// @vitest-environment jsdom

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, it, vi } from 'vitest'

import AuthoringNavigation from './authoring-navigation'

const { getModules, create, update, removeModule, replace, refresh } = vi.hoisted(() => ({
  getModules: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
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
vi.mock('@/actions/modules/module-actions', () => ({
  deleteModuleAction: removeModule,
  createModuleAction: create,
  updateModuleAction: update,
}))
vi.mock('@/hooks/use-toast', () => ({ toast: vi.fn() }))

const modules = [
  {
    id: 'parent',
    updatedAt: new Date(0),
    parentId: null,
    label: 'Parent',
    name: 'Parent',
    scenarioCount: 0,
    suites: [],
  },
  { id: 'child', parentId: 'parent', label: 'Parent / Child', name: 'Child', scenarioCount: 0, suites: [] },
]

beforeEach(() => {
  vi.resetAllMocks()
  getModules.mockResolvedValue(modules)
})

it('opens the scoped edit form from a filtered row and requires confirmation before deleting', async () => {
  const user = userEvent.setup()
  render(<AuthoringNavigation projectId="project-a" />)
  await user.type(await screen.findByRole('searchbox', { name: 'Find a module or suite' }), 'parent')
  update.mockResolvedValue({ status: 200, success: true })
  await user.click(screen.getByRole('button', { name: 'Edit module Parent' }))
  const popup = within(screen.getByRole('dialog', { name: 'Edit module' }))
  const name = popup.getByLabelText('Name')
  expect(name).toHaveValue('Parent')
  await user.clear(name)
  await user.type(name, 'Renamed')
  await user.click(popup.getByRole('button', { name: 'Save' }))
  await waitFor(() =>
    expect(update).toHaveBeenCalledWith(
      'project-a',
      expect.objectContaining({ name: 'Renamed' }),
      'parent',
      new Date(0).toISOString(),
    ),
  )
  expect(replace).not.toHaveBeenCalled()
  expect(screen.queryByRole('dialog', { name: 'Edit module' })).not.toBeInTheDocument()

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

it('adds a root module in place with no parent field', async () => {
  const user = userEvent.setup()
  create.mockResolvedValue({ success: true, data: { id: 'new' } })
  getModules
    .mockResolvedValueOnce(modules)
    .mockResolvedValue([...modules, { ...modules[0], id: 'new', name: 'Billing', label: 'Billing' }])
  render(<AuthoringNavigation projectId="project-a" />)
  await user.click(await screen.findByRole('button', { name: 'New module' }))
  const popup = await screen.findByRole('dialog', { name: 'New module' })
  expect(within(popup).queryByRole('combobox')).toBeNull()
  await user.type(within(popup).getByRole('textbox', { name: 'Name' }), ' Billing {Enter}')
  expect(create).toHaveBeenCalledWith('project-a', {
    name: 'Billing',
    parentId: '00000000-0000-0000-0000-000000000000',
  })
  expect(await screen.findByRole('list', { name: 'Billing' })).toBeVisible()
  expect(replace).not.toHaveBeenCalled()
})

it('keeps a failed save editable and reveals the child under the exact filtered parent on retry', async () => {
  const user = userEvent.setup()
  create
    .mockResolvedValueOnce({ success: false, error: 'Name taken' })
    .mockResolvedValueOnce({ success: true, data: { id: 'grandchild' } })
  getModules
    .mockResolvedValueOnce(modules)
    .mockResolvedValue([
      ...modules,
      { ...modules[1], id: 'grandchild', name: 'Cards', label: 'Parent / Child / Cards', parentId: 'child' },
    ])
  render(<AuthoringNavigation projectId="project-a" />)
  await user.type(screen.getByRole('searchbox'), 'child')
  await user.click(await screen.findByRole('button', { name: 'New submodule under Parent / Child' }))
  const input = await screen.findByRole('textbox', { name: 'Name' })
  await user.type(input, 'Card{Enter}')
  expect(await screen.findByRole('alert')).toHaveTextContent('Name taken')
  expect(input).toHaveValue('Card')
  await user.type(input, 's{Enter}')
  expect(create).toHaveBeenLastCalledWith('project-a', { name: 'Cards', parentId: 'child' })
  expect(screen.getByRole('searchbox')).toHaveValue('')
  const parent = await screen.findByRole('list', { name: 'Parent / Child' })
  expect(await within(parent).findByRole('button', { name: 'Cards' })).toHaveAttribute('aria-expanded', 'true')
  expect(replace).not.toHaveBeenCalled()
})
