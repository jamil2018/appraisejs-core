import { describe, expect, it } from 'vitest'
import stock from '../../../packages/cucumber-runtime/src/operations/definitions.json'
import { prepareSeleniumArtifact, seleniumSupportedOperationIds } from './selenium'
import { extendedSeleniumOperations } from './selenium-actions-extended'
import { statefulSeleniumOperations } from './selenium-stateful'
import { seleniumCredentialOperations } from './selenium-credential'
import { seleniumArtifactOperations } from './selenium-artifact-staging'
import { seleniumStructuredOperations } from './selenium-structured'
import { diagnosticSeleniumOperations } from './selenium-diagnostics'

const action = { id: 'action', version: '1', definitionHash: 'sha256:' + '1'.repeat(64) }
const open = {
  stepId: 'open',
  operationId: 'browser.navigation.navigate.to.environment.base.url',
  version: '1' as const,
  inputs: {},
  action,
}

describe('Selenium stock operation inventory', () => {
  it('maps 127 of 127 stock IDs, with every new operations and exact named stock parameters; no unknown ID', () => {
    const catalog = new Map(stock.map(op => [op.id, op]))
    expect(stock).toHaveLength(127)
    expect(extendedSeleniumOperations).toHaveLength(39)
    expect(seleniumSupportedOperationIds).toHaveLength(127)
    expect(new Set(seleniumSupportedOperationIds).size).toBe(127)
    expect(stock.filter(op => !seleniumSupportedOperationIds.includes(op.id))).toHaveLength(0)
    expect(statefulSeleniumOperations).toHaveLength(49)
    expect(diagnosticSeleniumOperations).toHaveLength(10)
    for (const [id, schema] of [
      ...extendedSeleniumOperations,
      ...statefulSeleniumOperations,
      ...diagnosticSeleniumOperations,
      ...seleniumArtifactOperations,
      ...seleniumCredentialOperations,
      ...seleniumStructuredOperations,
    ]) {
      expect(catalog.has(id), id).toBe(true)
      const op = catalog.get(id)!
      expect(Object.keys(schema.shape).sort(), id).toEqual(op.inputs.map(input => input.name).sort())
    }
  })
  it('admits native networkidle and rejects non-CSS locator, non-integer index, unsupported operations and unqualified Journey locator modes', () => {
    const test = (operationId: string, inputs: Record<string, string | number | boolean>, locatorMode?: 'journey') =>
      prepareSeleniumArtifact({
        changesData: true,
        cases: [
          {
            caseId: 'case',
            scenarioRevisionId: 'rev',
            title: 'test',
            steps: [
              open,
              { stepId: 'bad', operationId, version: '1', inputs, action, ...(locatorMode && { locatorMode }) },
            ],
          },
        ],
      })
    expect(() => test('browser.synchronization.wait.for.load.state', { state: 'networkidle' })).not.toThrow()
    expect(() =>
      test('browser.forms.select.dropdown.option.by.value', { elementName: 'text=foo', value: 'x' }),
    ).toThrow()
    expect(() =>
      test('browser.forms.select.dropdown.option.by.index', { elementName: '#select', index: 1.5 }),
    ).toThrow()
    expect(() => test('browser.forms.upload.file', { elementName: '#file', filePath: 'x' })).toThrow()
    expect(() => test('browser.assertions.visible', { target: '#visible' }, 'journey')).not.toThrow()
    expect(() => test('browser.mouse.click', { target: '#submit' }, 'journey')).toThrow(
      /Journey Selenium operation not qualified/,
    )
  })
})
