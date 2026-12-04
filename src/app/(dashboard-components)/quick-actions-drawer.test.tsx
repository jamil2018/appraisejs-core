/** @vitest-environment jsdom */

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import QuickActionsDrawer from './quick-actions-drawer'

const { pushMock } = vi.hoisted(() => ({ pushMock: vi.fn() }))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: pushMock }),
}))

describe('QuickActionsDrawer', () => {
  it('keeps the Journey action available when there is no readiness panel', () => {
    render(<QuickActionsDrawer projectId="project-1" />)

    expect(screen.getByRole('button', { name: /Start a Quality Journey/ })).toBeInTheDocument()
  })

  it('avoids a duplicate Journey action while keeping other project routes', async () => {
    const user = userEvent.setup()
    render(<QuickActionsDrawer projectId="project-1" showJourneyAction={false} />)

    expect(screen.queryByRole('button', { name: /Start a Quality Journey/ })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Create Suite/ }))
    expect(pushMock).toHaveBeenCalledWith('/test-suites/create?project=project-1')
  })
})
