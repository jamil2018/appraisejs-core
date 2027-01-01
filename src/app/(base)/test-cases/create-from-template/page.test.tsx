// @vitest-environment jsdom

import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

const {
  getAllTemplateTestCasesAction,
  listReadyStepDefinitionOptionsAction,
  listReferencedStepDefinitionOptionsAction,
  getAllTestSuitesAction,
  getAllLocatorsAction,
  getAllLocatorGroupsAction,
  getAllTagsAction,
  getAllTestCasesAction,
  getAllModulesAction,
  getAllEnvironmentsAction,
  createTestCaseAction,
  createTestSuiteAction,
  createTagAction,
  testCaseFormSpy,
  requireActiveProjectForMutation,
} = vi.hoisted(() => ({
  getAllTemplateTestCasesAction: vi.fn(),
  listReadyStepDefinitionOptionsAction: vi.fn(),
  listReferencedStepDefinitionOptionsAction: vi.fn(),
  getAllTestSuitesAction: vi.fn(),
  getAllLocatorsAction: vi.fn(),
  getAllLocatorGroupsAction: vi.fn(),
  getAllTagsAction: vi.fn(),
  getAllTestCasesAction: vi.fn(),
  getAllModulesAction: vi.fn(),
  getAllEnvironmentsAction: vi.fn(),
  createTestCaseAction: vi.fn(),
  createTestSuiteAction: vi.fn(),
  createTagAction: vi.fn(),
  testCaseFormSpy: vi.fn(() => <div>Mock Test Case Form</div>),
  requireActiveProjectForMutation: vi.fn(async () => ({ id: 'project-1' })),
}))

vi.mock('@/services/workspace-defaults/workspace-defaults-service', () => ({
  readPersonalDefaults: async () => ({ scenarioEditor: 'linear' }),
}))

vi.mock('@/lib/active-project', () => ({ requireActiveProjectForMutation }))

vi.mock('@/actions/template-test-case/template-test-case-actions', () => ({
  getAllTemplateTestCasesAction,
}))

vi.mock('@/actions/step-definition/step-definition-actions', () => ({
  listReadyStepDefinitionOptionsAction,
  listReferencedStepDefinitionOptionsAction,
}))

vi.mock('@/actions/locator/locator-actions', () => ({
  getAllLocatorsAction,
}))

vi.mock('@/actions/test-case/test-case-actions', () => ({
  createTestCaseAction,
  getAllTestCasesAction,
}))

vi.mock('@/actions/locator-groups/locator-group-actions', () => ({
  getAllLocatorGroupsAction,
}))

vi.mock('@/actions/tags/tag-actions', () => ({
  createTagAction,
  getAllTagsAction,
}))

vi.mock('@/actions/modules/module-actions', () => ({
  getAllModulesAction,
}))

vi.mock('@/actions/environments/environment-actions', () => ({
  getAllEnvironmentsAction,
}))

vi.mock('@/actions/test-suite/test-suite-actions', () => ({
  createTestSuiteAction,
  getAllTestSuitesAction,
}))

vi.mock('../test-case-form', () => ({
  __esModule: true,
  default: testCaseFormSpy,
}))

import CreateTestCaseFromTemplate from './page'
import { collectTemplateStepReferences } from './create-from-template-route-helpers'

describe('Create Test Scenario From Template page', () => {
  it('passes template options and the selected template defaults into the shared test scenario form', async () => {
    getAllTemplateTestCasesAction.mockResolvedValue({
      data: [
        {
          id: 'template-1',
          name: 'Login template',
          description: 'Reusable login flow',
          steps: [
            {
              id: 'step-row-1',
              order: 1,
              label: 'Fill email',
              gherkinStep: 'fill email',
              icon: 'INPUT',
              invocationJson: JSON.stringify({
                step: {
                  id: 'browser.forms.fill',
                  version: '1',
                  definitionHash: `sha256:${'a'.repeat(64)}`,
                },
                inputs: { email: 'qa@appraise.dev' },
                presentation: { keyword: 'When', description: 'fill email' },
              }),
              parameters: [
                {
                  id: 'param-1',
                  name: 'email',
                  defaultValue: 'qa@appraise.dev',
                  type: 'STRING',
                  order: 1,
                },
              ],
            },
            {
              id: 'step-row-1b',
              order: 2,
              label: 'Fill confirmation',
              gherkinStep: 'fill confirmation',
              icon: 'INPUT',
              invocationJson: JSON.stringify({
                step: {
                  id: 'browser.forms.fill',
                  version: '1',
                  definitionHash: `sha256:${'a'.repeat(64)}`,
                },
                inputs: { email: 'confirmation@appraise.dev' },
                presentation: { keyword: 'When', description: 'fill confirmation' },
              }),
              parameters: [],
            },
          ],
          flowBlocks: [
            {
              id: 'block-1',
              name: 'Account details',
              nodes: [{ flowNodeId: 'node-0' }, { flowNodeId: 'node-1' }],
            },
          ],
        },
        {
          id: 'template-2',
          name: 'Deprecated template',
          description: 'Keeps an immutable reference editable',
          steps: [
            {
              id: 'step-row-2',
              order: 1,
              label: 'Deprecated fill',
              gherkinStep: 'fill deprecated email',
              icon: 'INPUT',
              invocationJson: JSON.stringify({
                step: {
                  id: 'browser.forms.fill.deprecated',
                  version: '1',
                  definitionHash: `sha256:${'b'.repeat(64)}`,
                },
                inputs: { email: 'legacy@appraise.dev' },
                presentation: { keyword: 'When', description: 'fill deprecated email' },
              }),
              parameters: [],
            },
          ],
        },
      ],
    })
    listReadyStepDefinitionOptionsAction.mockResolvedValue({
      data: [
        {
          id: 'browser.forms.fill',
          version: '1',
          definitionHash: `sha256:${'a'.repeat(64)}`,
          label: 'Fill form field',
        },
      ],
    })
    listReferencedStepDefinitionOptionsAction.mockResolvedValue({
      data: [
        {
          reference: {
            id: 'browser.forms.fill',
            version: '1',
            definitionHash: `sha256:${'a'.repeat(64)}`,
          },
          title: 'Deprecated fill form field',
        },
        {
          reference: {
            id: 'browser.forms.fill.deprecated',
            version: '1',
            definitionHash: `sha256:${'b'.repeat(64)}`,
          },
          title: 'Deprecated immutable fill form field',
        },
      ],
    })
    getAllTestSuitesAction.mockResolvedValue({ data: [{ id: 'suite-1', name: 'Smoke' }] })
    getAllLocatorsAction.mockResolvedValue({ data: [{ id: 'locator-1', name: 'Email field' }] })
    getAllLocatorGroupsAction.mockResolvedValue({ data: [{ id: 'group-1', name: 'Auth' }] })
    getAllTagsAction.mockResolvedValue({ data: [{ id: 'tag-1', name: 'Regression' }] })
    getAllTestCasesAction.mockResolvedValue({ data: [{ id: 'case-1', title: 'Checkout case', steps: [], tags: [] }] })
    getAllModulesAction.mockResolvedValue({ data: [{ id: 'module-1', name: 'Auth' }] })
    getAllEnvironmentsAction.mockResolvedValue({ data: [{ id: 'env-1', name: 'Staging' }] })

    render(
      await CreateTestCaseFromTemplate({
        searchParams: Promise.resolve({ templateTestCaseId: 'template-1' }),
      }),
    )

    expect(screen.getByRole('heading', { name: 'Create Test Scenario From Template' })).toBeInTheDocument()
    expect(screen.getByText('Mock Test Case Form')).toBeInTheDocument()
    expect(listReferencedStepDefinitionOptionsAction).toHaveBeenCalledWith([
      {
        id: 'browser.forms.fill',
        version: '1',
        definitionHash: `sha256:${'a'.repeat(64)}`,
      },
      {
        id: 'browser.forms.fill.deprecated',
        version: '1',
        definitionHash: `sha256:${'b'.repeat(64)}`,
      },
    ])
    expect(testCaseFormSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        templateTestCases: expect.arrayContaining([
          expect.objectContaining({
            id: 'template-1',
            name: 'Login template',
          }),
        ]),
        initialAuthoringView: 'linear',
        defaultTemplateTestCaseId: 'template-1',
        defaultTitle: 'Login template',
        defaultDescription: 'Reusable login flow',
        environments: [{ id: 'env-1', name: 'Staging' }],
        stepDefinitions: [expect.objectContaining({ id: 'browser.forms.fill', version: '1' })],
        editorDefinitions: [
          expect.objectContaining({ title: 'Deprecated fill form field' }),
          expect.objectContaining({ title: 'Deprecated immutable fill form field' }),
        ],
        defaultNodesOrder: {
          'node-0': expect.objectContaining({
            label: 'Fill email',
            invocation: expect.objectContaining({
              step: expect.objectContaining({ id: 'browser.forms.fill', version: '1' }),
            }),
          }),
          'node-1': expect.objectContaining({ label: 'Fill confirmation' }),
        },
        defaultFlowBlocks: [{ id: expect.any(String), name: 'Account details', nodeIds: ['node-0', 'node-1'] }],
        onSubmitAction: createTestCaseAction,
        onCreateTestSuiteAction: createTestSuiteAction,
        onCreateTagAction: createTagAction,
        returnPath: '/test-cases?project=project-1',
      }),
      undefined,
    )
  })

  it('deduplicates exact references before the bounded editor-metadata request', () => {
    const reference = {
      id: 'browser.forms.fill.deprecated',
      version: '1',
      definitionHash: `sha256:${'b'.repeat(64)}`,
    }
    const templates = [
      {
        id: 'template-repeated',
        name: 'Repeated legacy references',
        steps: Array.from({ length: 513 }, (_, index) => ({
          id: `step-${index}`,
          invocationJson: JSON.stringify({
            step: reference,
            inputs: { email: 'legacy@appraise.dev' },
            presentation: { keyword: 'When', description: 'fill legacy email' },
          }),
          parameters: [],
        })),
      },
    ]

    expect(collectTemplateStepReferences(templates as never)).toEqual([reference])
  })
})
