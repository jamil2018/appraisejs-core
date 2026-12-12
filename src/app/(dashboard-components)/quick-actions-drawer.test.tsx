/** @vitest-environment jsdom */

import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import QuickActionsDrawer from './quick-actions-drawer'

describe('QuickActionsDrawer', () => {
  it('keeps the Journey action available when there is no readiness panel', () => {
    render(<QuickActionsDrawer projectId="project-1" />)

    expect(screen.getByRole('link', { name: /Start a Quality Journey/ })).toHaveAttribute(
      'href',
      '/quality-journeys/new?project=project-1',
    )
  })

  it('avoids a duplicate Journey action while keeping other project routes', () => {
    render(<QuickActionsDrawer projectId="project-1" showJourneyAction={false} />)

    expect(screen.queryByRole('link', { name: /Start a Quality Journey/ })).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Create suite/ })).toHaveAttribute(
      'href',
      '/test-suites/create?project=project-1',
    )
  })
})
