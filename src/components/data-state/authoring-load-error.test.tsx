// @vitest-environment jsdom

import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import AuthoringLoadError from './authoring-load-error'

describe('AuthoringLoadError', () => {
  it('retains navigation and collapsed diagnostic detail on load failure', () => {
    const message = 'Server error occurred: Shared resource mutation requires exact coverage and association proof.'
    render(
      <AuthoringLoadError
        title="Modify Test Scenario"
        listHref="/test-cases"
        listLabel="Back to test scenarios"
        message={message}
      />,
    )

    expect(screen.getByRole('heading', { name: 'Modify Test Scenario' })).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('Form unavailable')
    expect(screen.getByRole('alert')).toHaveTextContent('No changes were made.')
    expect(screen.getByRole('link', { name: 'Back to test scenarios' })).toHaveAttribute('href', '/test-cases')
    expect(screen.getByText(message).closest('details')).not.toHaveAttribute('open')
    expect(screen.getByText('Error details')).toBeInTheDocument()
  })
})
