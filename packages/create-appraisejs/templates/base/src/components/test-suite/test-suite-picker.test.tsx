// @vitest-environment jsdom

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import TestSuitePicker from './test-suite-picker'

describe('TestSuitePicker', () => {
  it('offers recoverable suite creation and refresh from an empty picker', async () => {
    const user = userEvent.setup()
    const onRefresh = vi.fn()
    render(
      <TestSuitePicker
        testSuites={[]}
        selectedSuites={[]}
        onSave={vi.fn()}
        triggerPlaceholder="Select test suite(s)"
        dialogTitle="Select Test Suites"
        dialogDescription="Pick suites"
        selectedLabel="Selected suites"
        emptyActionHref="/test-suites/create"
        onRefresh={onRefresh}
      />,
    )

    await user.click(screen.getByRole('button', { name: /select test suite/i }))
    expect(screen.getByRole('link', { name: /create a test suite/i })).toHaveAttribute('target', '_blank')
    await user.click(screen.getByRole('button', { name: /refresh available suites/i }))
    expect(onRefresh).toHaveBeenCalledOnce()
  })

  it('shows unavailable selections and lets the user clear them', async () => {
    const user = userEvent.setup()
    const onSave = vi.fn()
    render(
      <TestSuitePicker
        testSuites={[]}
        selectedSuites={[{ testSuiteId: 'gone', runAll: true, testCaseIds: [] }]}
        onSave={onSave}
        triggerPlaceholder="Select suites"
        dialogTitle="Select suites"
        dialogDescription="Pick suites"
        selectedLabel="Selected suites"
      />,
    )
    expect(screen.getByRole('alert')).toHaveTextContent('no longer available')
    await user.click(screen.getByRole('button', { name: 'Clear selection' }))
    expect(onSave).toHaveBeenCalledWith([])
  })
  it.each([false, true])('preserves explicit child selection with both selected %s', async both => {
    const user = userEvent.setup()
    const onSave = vi.fn()

    render(
      <TestSuitePicker
        testSuites={[
          {
            id: 'suite-1',
            name: 'Checkout',
            description: 'Checkout flow',
            module: { id: 'module-1', name: 'Payments' },
            tags: [],
            testCases: [
              {
                id: 'case-1',
                title: 'Pay with card',
                description: 'Card path',
                steps: [],
                tags: [],
              },
              {
                id: 'case-2',
                title: 'Pay with wallet',
                description: 'Wallet path',
                steps: [],
                tags: [],
              },
            ],
          } as never,
        ]}
        selectedSuites={[]}
        onSave={onSave}
        triggerPlaceholder="Select test suite(s)"
        dialogTitle="Select Test Suites"
        dialogDescription="Pick suites"
        selectedLabel="Selected suites"
      />,
    )

    await user.click(screen.getByRole('button', { name: /select test suite/i }))
    expect(
      screen.getByRole('textbox', { name: /search suites, modules, tags, or child test cases/i }),
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /checkout/i }))
    await user.click(screen.getByRole('checkbox', { name: 'Select test case Pay with card' }))
    if (both) await user.click(screen.getByRole('checkbox', { name: 'Select test case Pay with wallet' }))
    await user.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => {
      expect(onSave).toHaveBeenCalledWith([
        {
          testSuiteId: 'suite-1',
          runAll: false,
          testCaseIds: both ? ['case-1', 'case-2'] : ['case-1'],
        },
      ])
    })
  })
})
