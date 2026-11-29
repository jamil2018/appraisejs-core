// @vitest-environment jsdom

import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { PreparedScenarioFlow } from './prepared-scenario-flow'
import type { ScenarioFlowNode } from './scenario-flow-canvas'

vi.mock('./scenario-flow-canvas', () => ({
  ScenarioFlowCanvas: ({
    items,
    label,
    selectedIndex,
    onSelect,
  }: {
    items: ScenarioFlowNode[]
    label: string
    selectedIndex: number
    onSelect: (index: number) => void
  }) => (
    <section aria-label={label}>
      {items.map((item, index) => (
        <button aria-pressed={index === selectedIndex} key={index} onClick={() => onSelect(index)}>
          {index + 1}. {item.title}
        </button>
      ))}
    </section>
  ),
}))

describe('PreparedScenarioFlow', () => {
  it('drills into every prepared operation for a semantic step and returns to its source', async () => {
    const user = userEvent.setup()
    render(
      <PreparedScenarioFlow
        scenarios={[
          {
            capsuleId: 'capsule-1',
            title: 'Verify sign-in',
            steps: [
              { id: 'navigate', action: 'Open sign-in', expected: 'Sign-in form is visible' },
              { id: 'fill', action: 'Fill authentication fields', expected: 'Credentials are entered' },
            ],
            operations: [
              {
                stepId: 'navigate',
                title: 'Open page',
                operationId: 'browser.navigation.goto',
                inputs: [{ name: 'url', type: 'string', value: 'https://example.test/sign-in' }],
              },
              {
                stepId: 'fill',
                title: 'Fill input field',
                operationId: 'browser.input.fill',
                inputs: [{ name: 'target', type: 'locator', value: 'username', source: 'Locator' }],
              },
              {
                stepId: 'fill',
                title: 'Fill input field',
                operationId: 'browser.input.fill',
                version: '1',
                description: 'Enter text in the target field.',
                signature: [
                  { name: 'target', type: 'locator' },
                  { name: 'value', type: 'string' },
                  { name: 'timeout', type: 'number', optional: true },
                ],
                inputs: [
                  { name: 'target', type: 'locator', value: 'password', source: 'Locator' },
                  { name: 'value', type: 'string', value: 'Hidden value', source: 'Test data' },
                ],
              },
            ],
          },
          {
            capsuleId: 'capsule-2',
            title: 'Verify sign-out',
            steps: [{ id: 'logout', action: 'Sign out' }],
            operations: [],
          },
        ]}
      />,
    )

    const semanticGraph = screen.getByRole('region', { name: 'Semantic step graph' })
    await user.click(within(semanticGraph).getByRole('button', { name: '2. Fill authentication fields' }))
    expect(screen.getByText('Expected outcome · Credentials are entered')).toBeVisible()
    const operations = screen.getByRole('list', { name: 'Operations for Fill authentication fields' })
    const [first, second] = within(operations).getAllByRole('button')
    expect(first).toHaveTextContent('2Fill input field')
    expect(second).toHaveTextContent('3Fill input field')
    await user.click(second)

    const detailGraph = screen.getByRole('region', { name: 'Detailed operation graph' })
    expect(within(detailGraph).getByRole('button', { name: '3. Fill input field' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    const inspector = screen.getByRole('region', { name: 'Operation inspector' })
    expect(inspector).toHaveTextContent('browser.input.fill(target: locator, value: string, timeout?: number)')
    expect(inspector).toHaveTextContent('Enter text in the target field.')
    expect(inspector).toHaveTextContent('Frozen version 1')
    expect(inspector).toHaveTextContent('password')
    expect(inspector).toHaveTextContent('Hidden value')
    await user.click(within(detailGraph).getByRole('button', { name: '2. Fill input field' }))
    expect(inspector).toHaveTextContent('username')
    expect(inspector).not.toHaveTextContent('Hidden value')
    await user.click(within(inspector).getByRole('button', { name: 'Fill authentication fields' }))
    expect(screen.getByRole('button', { name: '2. Fill authentication fields' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await user.click(screen.getByRole('button', { name: 'Verify sign-out' }))
    expect(screen.getByRole('button', { name: 'Semantic' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: '1. Sign out' })).toHaveAttribute('aria-pressed', 'true')
  })
})
