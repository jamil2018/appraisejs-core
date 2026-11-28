// @vitest-environment jsdom

import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { PreparedScenarioFlow } from './prepared-scenario-flow'

describe('PreparedScenarioFlow', () => {
  it('shows the prepared operation and its provided inputs for selected and expanded steps', () => {
    render(
      <PreparedScenarioFlow
        scenarios={[
          {
            scenarioRevisionId: 'scenario-r1',
            title: 'Place a guest order',
            steps: [
              {
                stepId: 'one',
                title: 'Open checkout',
                expected: 'Checkout form is visible',
                operations: [
                  { operationId: 'browser.navigation.goto', inputs: { url: 'https://example.test/checkout' } },
                ],
              },
              {
                stepId: 'two',
                title: 'Enter item',
                expected: 'The item is in the cart',
                operations: [
                  { operationId: 'browser.forms.fill', inputs: { target: 'checkout.item', value: 'Travel mug' } },
                ],
              },
            ],
          },
        ]}
      />,
    )

    expect(screen.getByText('browser.navigation.goto')).toBeInTheDocument()
    expect(screen.queryByText('browser.forms.fill')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '2. Enter item' }))
    expect(screen.getByText('browser.forms.fill')).toBeInTheDocument()
    expect(screen.getByText('Travel mug')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Expand flow' }))
    expect(screen.getByText('browser.navigation.goto')).toBeInTheDocument()
    expect(screen.getByText('browser.forms.fill')).toBeInTheDocument()
  })
})
