// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import LocatorGroupForm from './locator-group-form'
const push = vi.hoisted(() => vi.fn())
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }))
vi.mock('@/actions/locator-groups/locator-group-actions', () => ({
  checkLocatorGroupNameUniqueAction: async () => ({ status: 200, data: { isUnique: true } }),
}))
it('keeps rejected changes editable and explains an association conflict', async () => {
  const user = userEvent.setup()
  render(
    <LocatorGroupForm
      id="group"
      projectId="north"
      defaultValues={{ name: 'Home', moduleId: 'm', route: '/' }}
      moduleList={[{ id: 'm', name: 'Main' } as never]}
      successTitle="Saved"
      successMessage="Done"
      onSubmitAction={async () => ({
        status: 409,
        success: false,
        details: { reason: 'DOMAIN_COVERAGE_INCOMPLETE_OR_CORRUPT' },
      })}
    />,
  )
  const route = screen.getByPlaceholderText('Enter / for the root page or /login')
  await user.type(route, 'catalog')
  await user.click(screen.getByRole('button', { name: /save/i }))
  expect(await screen.findByRole('alert')).toHaveTextContent('could not verify its coverage and associations')
  expect(route).toHaveValue('/catalog')
  expect(push).not.toHaveBeenCalled()
})

it('keeps Save disabled for a whitespace-only group name', async () => {
  const user = userEvent.setup()
  const onSubmitAction = vi.fn()
  render(
    <LocatorGroupForm
      projectId="north"
      defaultValues={{ name: 'Home', moduleId: 'm', route: '/' }}
      moduleList={[{ id: 'm', name: 'Main' } as never]}
      successTitle="Saved"
      successMessage="Done"
      onSubmitAction={onSubmitAction}
    />,
  )
  const name = screen.getByPlaceholderText('Enter locator group name')
  await user.clear(name)
  await user.type(name, '   ')
  expect(screen.getByRole('button', { name: /save/i })).toBeDisabled()
  expect(onSubmitAction).not.toHaveBeenCalled()
})
