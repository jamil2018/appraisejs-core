// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import Page from './page'

const mocks = vi.hoisted(() => ({
  project: vi.fn(),
  readCase: vi.fn(),
  definitions: vi.fn(),
  locators: vi.fn(),
  coverage: vi.fn(),
}))
vi.mock('@/lib/active-project', () => ({ requireActiveProject: mocks.project }))
vi.mock('@/services/test-case/test-case-service', () => ({ getTestCaseByIdOrThrow: mocks.readCase }))
vi.mock('@/services/coordinator/quality-journey-shared-resource-guard-service', () => ({
  hasTestCaseEditCoverage: mocks.coverage,
}))
vi.mock('@/services/test-case/manual-authoring-proof', () => ({ canOpenManualCaseEditor: vi.fn() }))
vi.mock('@/actions/step-definition/step-definition-actions', () => ({
  listReferencedStepDefinitionOptionsAction: mocks.definitions,
}))
vi.mock('@/config/db-config', () => ({ default: { locator: { findMany: mocks.locators } } }))

const locatorId = 'a7c5c7f9-dab4-41cf-a277-c0d9cebe8866'
const reference = { id: 'browser.expect-text', version: '1', definitionHash: `sha256:${'a'.repeat(64)}` }
const sentence = `Then the ${locatorId} element should contain the text Welcome`
const invocation = { step: reference, inputs: { target: locatorId, text: 'Welcome' } }

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

it('shows a project-scoped locator name in current case detail without changing stored invocation', async () => {
  mocks.project.mockResolvedValue({ id: 'project-a' })
  mocks.readCase.mockResolvedValue({
    id: 'case-a',
    title: 'Home shows Welcome',
    description: '',
    steps: [
      {
        id: 'step-a',
        label: 'Inspect heading',
        order: 0,
        gherkinStep: sentence,
        invocationJson: JSON.stringify(invocation),
      },
    ],
  })
  mocks.coverage.mockResolvedValue(false)
  mocks.definitions.mockResolvedValue({
    status: 200,
    success: true,
    data: [
      {
        reference,
        inputs: [
          { name: 'target', type: 'locator' },
          { name: 'text', type: 'string' },
        ],
      },
    ],
  })
  mocks.locators.mockResolvedValue([{ id: locatorId, name: 'Home heading' }])
  render(
    await Page({ params: Promise.resolve({ id: 'case-a' }), searchParams: Promise.resolve({ project: 'project-a' }) }),
  )
  expect(screen.getByText('Then the Home heading element should contain the text Welcome')).toBeVisible()
  expect(screen.queryByText(sentence)).not.toBeInTheDocument()
  expect(mocks.locators).toHaveBeenCalledWith(
    expect.objectContaining({ where: expect.objectContaining({ targetProjectId: 'project-a', archivedAt: null }) }),
  )
  expect(invocation.inputs.target).toBe(locatorId)
})

it('keeps the saved sentence when the locator is unavailable in this project', async () => {
  mocks.project.mockResolvedValue({ id: 'project-a' })
  mocks.readCase.mockResolvedValue({
    id: 'case-a',
    title: 'Home shows Welcome',
    description: '',
    steps: [
      {
        id: 'step-a',
        label: 'Inspect heading',
        order: 0,
        gherkinStep: sentence,
        invocationJson: JSON.stringify(invocation),
      },
    ],
  })
  mocks.coverage.mockResolvedValue(false)
  mocks.definitions.mockResolvedValue({
    status: 200,
    success: true,
    data: [{ reference, inputs: [{ name: 'target', type: 'locator' }] }],
  })
  mocks.locators.mockResolvedValue([])
  render(
    await Page({ params: Promise.resolve({ id: 'case-a' }), searchParams: Promise.resolve({ project: 'project-a' }) }),
  )
  expect(screen.getByText(sentence)).toBeVisible()
})
