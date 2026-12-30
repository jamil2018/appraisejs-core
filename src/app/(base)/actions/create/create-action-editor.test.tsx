// @vitest-environment jsdom

import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { CreateActionEditor } from './create-action-editor'

const mocks = vi.hoisted(() => ({ address: '' }))
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(mocks.address) }))
vi.mock('../step-definition-draft-editor', () => ({
  StepDefinitionDraftEditor: ({ onCreated }: { onCreated: (id: string) => void }) => (
    <>
      <input aria-label="Action name" />
      <button onClick={() => onCreated('draft-1')}>Save</button>
    </>
  ),
}))

beforeEach(() => {
  mocks.address = 'project=project-a'
  window.history.replaceState(null, '', '/actions/create?project=project-a')
})

describe('CreateActionEditor', () => {
  it('keeps the open work when its first save changes the address, and starts afresh for a new action', () => {
    const { rerender } = render(<CreateActionEditor />)
    const name = screen.getByLabelText('Action name')
    fireEvent.change(name, { target: { value: 'Greet' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(window.location.search).toBe('?draft=draft-1&project=project-a')

    mocks.address = 'draft=draft-1&project=project-a'
    rerender(<CreateActionEditor />)
    expect(screen.getByLabelText('Action name')).toHaveValue('Greet')

    mocks.address = 'project=project-a'
    rerender(<CreateActionEditor />)
    expect(screen.getByLabelText('Action name')).toHaveValue('')
  })
})
