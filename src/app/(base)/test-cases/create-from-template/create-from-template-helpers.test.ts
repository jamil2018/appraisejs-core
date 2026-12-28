import { StepParameterType, StepIcon } from '@prisma/client'
import { describe, expect, it, vi } from 'vitest'

import {
  getConvertedTemplateTestCaseData,
  getFieldErrorMessage,
  getTemplateSelectionOptions,
  getTemplateTestCaseWithSteps,
} from './create-from-template-helpers'

vi.mock('@prisma/client', () => ({
  StepParameterType: { STRING: 'STRING' },
  StepIcon: { INPUT: 'INPUT' },
}))

describe('create-from-template helpers', () => {
  it('formats field errors and selection options for the route form', () => {
    expect(getFieldErrorMessage('Template test case is required')).toBe('Template test case is required')
    expect(getFieldErrorMessage({ message: 'Missing selection' })).toBe('Missing selection')

    expect(
      getTemplateSelectionOptions([
        { id: 'template-1', name: 'Login flow' },
        { id: 'template-2', name: 'Checkout flow' },
      ]),
    ).toEqual([
      { label: 'Login flow', value: 'template-1' },
      { label: 'Checkout flow', value: 'template-2' },
    ])
  })

  it('narrows template test cases with steps and converts valid template data', () => {
    const invocation = {
      step: {
        id: 'browser.form.fill',
        version: '1',
        definitionHash: `sha256:${'a'.repeat(64)}`,
      },
      inputs: { email: 'qa@appraise.dev' },
      presentation: { keyword: 'When' as const, description: 'fill email' },
    }
    const templateTestCase = getTemplateTestCaseWithSteps({
      id: 'template-1',
      name: 'Login flow',
      description: 'Reusable login flow',
      steps: [
        {
          id: 'step-row-1',
          order: 1,
          label: 'Fill email',
          gherkinStep: 'fill email',
          icon: StepIcon.INPUT,
          invocationJson: JSON.stringify(invocation),
          parameters: [
            {
              id: 'param-1',
              name: 'email',
              defaultValue: 'qa@appraise.dev',
              type: StepParameterType.STRING,
              order: 1,
            },
          ],
        },
      ],
    })

    expect(templateTestCase).not.toBeNull()

    const conversion = getConvertedTemplateTestCaseData(templateTestCase!)
    expect(conversion.error).toBeNull()
    expect(conversion.convertedData).toEqual({
      title: 'Login flow',
      description: 'Reusable login flow',
      testSuiteIds: [],
      flowBlocks: [],
      nodesOrder: {
        'node-0': {
          nodeId: 'node-0',
          order: 1,
          label: 'Fill email',
          gherkinStep: 'fill email',
          icon: StepIcon.INPUT,
          parameters: [
            {
              name: 'email',
              value: 'qa@appraise.dev',
              type: StepParameterType.STRING,
              order: 1,
            },
          ],
          invocation,
        },
      },
    })
  })

  it('rejects invalid converted template data', () => {
    const invalidTemplateTestCase = getTemplateTestCaseWithSteps({
      id: 'template-1',
      name: 'No steps',
      description: null,
      steps: [],
    })

    const conversion = getConvertedTemplateTestCaseData(invalidTemplateTestCase!)
    expect(conversion.convertedData).toBeNull()
    expect(conversion.error).toBe('At least one step is required')
  })

  it('gives each generated copy fresh flow block IDs without changing its nodes', () => {
    const invocation = JSON.stringify({
      step: { id: 'browser.navigation.goto', version: '1', definitionHash: `sha256:${'a'.repeat(64)}` },
      inputs: { url: '/' },
      presentation: { keyword: 'When', description: 'navigate' },
    })
    const template = getTemplateTestCaseWithSteps({
      id: 'template-grouped',
      name: 'Grouped navigation',
      steps: ['first', 'second'].map((name, order) => ({
        id: name,
        flowNodeId: name,
        order,
        label: name,
        gherkinStep: 'navigate',
        icon: StepIcon.INPUT,
        invocationJson: invocation,
        parameters: [],
      })),
      flowBlocks: [
        {
          id: 'persistent-template-block',
          name: 'Setup',
          nodes: [{ flowNodeId: 'first' }, { flowNodeId: 'second' }],
        },
      ],
    })!
    const first = getConvertedTemplateTestCaseData(template).convertedData!
    const second = getConvertedTemplateTestCaseData(template).convertedData!
    expect(first.flowBlocks[0]).toMatchObject({ name: 'Setup', nodeIds: ['first', 'second'] })
    expect(second.flowBlocks[0]).toMatchObject({ name: 'Setup', nodeIds: ['first', 'second'] })
    expect(first.flowBlocks[0].id).not.toBe('persistent-template-block')
    expect(second.flowBlocks[0].id).not.toBe(first.flowBlocks[0].id)
  })
})
