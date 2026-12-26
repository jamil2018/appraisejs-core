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
            compatibility: {
              eligible: false,
              reason: 'The operation needs a runtime binding.',
              stepId: 'fill',
              operationId: 'browser.input.fill',
            },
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

    const compatibility = screen.getByRole('region', { name: 'Native runner compatibility' })
    expect(compatibility).toHaveTextContent('The operation needs a runtime binding.')
    expect(compatibility).toHaveTextContent('Step fill.')
    expect(compatibility).toHaveTextContent('Operation browser.input.fill.')
    const semanticGraph = await screen.findByRole('region', { name: 'Semantic step graph' })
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

it.each([true, false])('separates operation compatibility from direct approval for export (%s)', directApproval => {
  const scenario = {
    capsuleId: 'c',
    capsuleHash: 'sha256:' + 'a'.repeat(64),
    title: 'Example',
    steps: [],
    operations: [],
    directApproval,
    // Most real Journeys run in the legacy runner. That must not hide their export.
    compatibility: { eligible: false as const, reason: 'Not qualified for native execution.' },
    sourceExport: { eligible: true as const, operations: 1, selenium: true },
  }
  const scope = {
    projectId: 'p',
    journeyId: 'j',
    environments: [{ id: 'e', name: 'Local', baseUrl: 'http://127.0.0.1/', hash: 'hash' }],
  }
  render(<PreparedScenarioFlow scenarios={[scenario]} exportScope={scope} />)
  expect(screen.getByText('Native runner compatibility')).toBeVisible()
  if (directApproval) expect(screen.getByLabelText('Export environment')).toHaveValue('')
  else {
    expect(screen.getByText(/requires a direct human approval/)).toBeVisible()
    expect(screen.queryByLabelText('Export environment')).not.toBeInTheDocument()
  }
})

it('names the step that blocks an export and offers only the frameworks that can select its elements', () => {
  const scope = {
    projectId: 'p',
    journeyId: 'j',
    environments: [{ id: 'e', name: 'Shop', baseUrl: 'https://shop.example/', hash: 'hash' }],
  }
  const scenario = {
    capsuleId: 'c',
    capsuleHash: 'hash',
    title: 'Upload',
    steps: [],
    operations: [],
    directApproval: true,
  }
  const blocked = {
    eligible: false as const,
    reason: 'Export does not support this step.',
    operationId: 'browser.upload',
  }
  const { rerender } = render(
    <PreparedScenarioFlow scenarios={[{ ...scenario, sourceExport: blocked }]} exportScope={scope} />,
  )
  expect(screen.getByText(/can’t be exported as code/)).toHaveTextContent('Operation browser.upload.')
  expect(screen.queryByLabelText('Export environment')).not.toBeInTheDocument()
  const playwrightOnly = { eligible: true as const, operations: 1, selenium: false }
  rerender(<PreparedScenarioFlow scenarios={[{ ...scenario, sourceExport: playwrightOnly }]} exportScope={scope} />)
  expect(screen.getByRole('option', { name: 'Playwright' })).toBeEnabled()
  expect(screen.getByRole('option', { name: /Selenium/ })).toBeDisabled()
})

it('loads the preview from the scoped download and clears it when the framework changes', async () => {
  const user = userEvent.setup()
  const source = 'const approvedValue = "<h1>local receipt</h1>"\n'
  const fetchSource = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(new Response(source, { headers: { 'X-Appraise-Plan-Hash': 'sha256:fixture' } }))
    .mockResolvedValueOnce(new Response('Stale approval', { status: 409 }))
  try {
    render(
      <PreparedScenarioFlow
        scenarios={[
          {
            capsuleId: 'c',
            capsuleHash: 'sha256:' + 'a'.repeat(64),
            title: 'Example',
            steps: [],
            operations: [],
            directApproval: true,
            sourceExport: { eligible: true, operations: 1, selenium: true },
          },
        ]}
        exportScope={{
          projectId: 'p',
          journeyId: 'j',
          environments: [{ id: 'e', name: 'Local', baseUrl: 'http://127.0.0.1/', hash: 'hash' }],
        }}
      />,
    )
    await user.selectOptions(screen.getByLabelText('Export environment'), 'e')
    expect(screen.queryByRole('button', { name: 'Preview prepared source' })).not.toBeInTheDocument()
    await user.selectOptions(screen.getByLabelText('Export framework'), 'playwright')
    const preview = screen.getByRole('button', { name: 'Preview prepared source' })
    const link = screen.getByRole('link', { name: 'Download prepared source' })
    await user.click(preview)
    expect(fetchSource).toHaveBeenCalledWith(link.getAttribute('href'), { cache: 'no-store' })
    expect((await screen.findByLabelText('Prepared native source code')).textContent).toBe(source)
    expect(screen.getByText('Plan sha256:fixture')).toBeVisible()
    await user.selectOptions(screen.getByLabelText('Export framework'), 'selenium')
    expect(screen.queryByLabelText('Prepared native source code')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Preview prepared source' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('The prepared source could not be verified.')
  } finally {
    fetchSource.mockRestore()
  }
})
