// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'

import { BranchChanges } from './branch-changes'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))

it('shows the reviewed repository and exact commit tips before a user confirms a specific branch action', () => {
  const tips = { local: 'a'.repeat(40), base: 'b'.repeat(40) }
  const identity = { branch: 'fixture/review', base: 'main', repository: 'fixture/receipt' }
  const props = { children: null, apply: vi.fn(), setupHref: '/collaboration/repository' }
  const { rerender } = render(
    <BranchChanges {...props} card={{ ...identity, state: 'unpublished', tips, next: 'push' }} />,
  )
  expect(screen.getByText(identity.repository)).toBeTruthy()
  expect(screen.getByText('fixture/review → main')).toBeTruthy()
  fireEvent.click(screen.getByText('Reviewed commits'))
  expect(screen.getByText(tips.local)).toBeTruthy()
  expect(screen.getByText(tips.base)).toBeTruthy()
  expect(screen.getByText('Unpublished')).toBeTruthy()
  expect(screen.getByRole('checkbox').hasAttribute('required')).toBe(true)
  expect(screen.getByRole('button', { name: 'Push branch' })).toBeTruthy()
  rerender(
    <BranchChanges
      {...props}
      card={{ ...identity, state: 'equal', tips: { ...tips, remote: tips.local }, next: 'open-pr' }}
    />,
  )
  expect(screen.getAllByText(tips.local)).toHaveLength(2)
  expect(screen.queryByText('Push branch')).toBeNull()
  expect(screen.getByRole('button', { name: 'Open pull request' })).toBeTruthy()
  rerender(<BranchChanges {...props} card={{ state: 'unavailable' }} />)
  expect(screen.queryByText(identity.repository)).toBeNull()
  expect(screen.queryByRole('checkbox')).toBeNull()
  expect(props.apply).not.toHaveBeenCalled()
})
