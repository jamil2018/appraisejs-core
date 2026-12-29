// @vitest-environment jsdom

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import TagForm from './tag-form'

const { push, toast } = vi.hoisted(() => ({
  push: vi.fn(),
  toast: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push,
  }),
}))

vi.mock('@/hooks/use-toast', () => ({
  toast,
}))

describe('TagForm', () => {
  beforeEach(() => {
    push.mockReset()
    toast.mockReset()
  })

  it('keeps the draft after an interrupted response and clears the warning on a successful retry', async () => {
    const user = userEvent.setup()
    const save = vi.fn().mockRejectedValueOnce(new Error('transport detail')).mockResolvedValueOnce({ status: 200 })
    render(<TagForm successTitle="Tag created" successMessage="Saved" onSubmitAction={save} />)
    await user.type(screen.getByLabelText('Name'), 'Smoke')
    await user.type(screen.getByLabelText('Tag Expression'), '@smoke')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t confirm the save')
    expect(screen.getByLabelText('Name')).toHaveValue('Smoke')
    expect(screen.getByLabelText('Tag Expression')).toHaveValue('@smoke')
    expect(push).not.toHaveBeenCalled()
    expect(toast).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(push).toHaveBeenCalledWith('/tags'))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(save).toHaveBeenCalledTimes(2)
  })

  it('submits valid values, shows a toast, and navigates back to the tags list', async () => {
    const user = userEvent.setup()
    const onSubmitAction = vi.fn().mockResolvedValue({
      status: 200,
    })

    render(
      <TagForm successTitle="Tag created" successMessage="Tag created successfully" onSubmitAction={onSubmitAction} />,
    )

    await user.type(screen.getByLabelText('Name'), 'Smoke')
    await user.type(screen.getByLabelText('Tag Expression'), '@smoke')
    await user.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => {
      expect(onSubmitAction).toHaveBeenCalledWith(
        undefined,
        {
          name: 'Smoke',
          tagExpression: '@smoke',
        },
        undefined,
      )
    })

    expect(toast).toHaveBeenCalledWith({
      title: 'Tag created',
      description: 'Tag created successfully',
    })
    expect(push).toHaveBeenCalledWith('/tags')
  })

  it('does not redirect and calls onSuccess with created tag data in dialog mode', async () => {
    const user = userEvent.setup()
    const onSuccess = vi.fn()
    const onSubmitAction = vi.fn().mockResolvedValue({
      status: 200,
      data: {
        id: 'tag-2',
        name: 'Inline Tag',
        tagExpression: '@inline',
      },
    })

    render(
      <TagForm
        successTitle="Tag created"
        successMessage="Tag created successfully"
        onSubmitAction={onSubmitAction}
        onSuccess={onSuccess}
        redirectPath={null}
      />,
    )

    await user.type(screen.getByLabelText('Name'), 'Inline Tag')
    await user.type(screen.getByLabelText('Tag Expression'), '@inline')
    await user.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => {
      expect(onSuccess).toHaveBeenCalledWith({
        id: 'tag-2',
        name: 'Inline Tag',
        tagExpression: '@inline',
      })
    })

    expect(push).not.toHaveBeenCalled()
  })

  it('shows validation feedback for an invalid tag expression and does not submit', async () => {
    const user = userEvent.setup()
    const onSubmitAction = vi.fn()

    render(
      <TagForm successTitle="Tag created" successMessage="Tag created successfully" onSubmitAction={onSubmitAction} />,
    )

    await user.type(screen.getByLabelText('Name'), 'Smoke')
    await user.type(screen.getByLabelText('Tag Expression'), 'smoke')

    expect(
      screen.getByText('Tag expression must be a single tag starting with @ and contain no spaces (e.g., "@smoke")'),
    ).toBeInTheDocument()

    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    expect(onSubmitAction).not.toHaveBeenCalled()
  })
})
