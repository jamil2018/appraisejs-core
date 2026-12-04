import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  builtInStepDefinitions,
  computeStepReferenceHash,
} from '../../../packages/cucumber-runtime/src/step-definitions/index.ts'
import { generateExecutableBindings } from './binding-generator'

const reloadDefinition = builtInStepDefinitions.find(
  definition => definition.identity.id === 'browser.navigation.reload',
)!
const reloadInvocation = {
  step: {
    id: reloadDefinition.identity.id,
    version: reloadDefinition.identity.version,
    definitionHash: computeStepReferenceHash(reloadDefinition),
  },
  inputs: {},
}
const sealedDefinitions = [{ step: reloadInvocation.step, definition: reloadDefinition }]

async function expectGeneratedBindingToDryRun(root: string, source: string, feature: string) {
  await Promise.all([
    fs.mkdir(path.join(root, 'features')),
    fs.mkdir(path.join(root, 'bindings')),
    fs.mkdir(path.join(root, 'reports')),
  ])
  await Promise.all([
    fs.writeFile(path.join(root, 'features/test.feature'), feature),
    fs.writeFile(path.join(root, 'bindings/test.mjs'), source),
    fs.writeFile(
      path.join(root, 'cucumber.mjs'),
      "export default { paths: ['features/test.feature'], import: ['bindings/test.mjs'], format: ['json:reports/test.json'], publishQuiet: true }\n",
    ),
  ])
  expect(() =>
    execFileSync(
      process.execPath,
      [path.resolve('node_modules/@cucumber/cucumber/bin/cucumber.js'), '--config', 'cucumber.mjs', '--dry-run'],
      { cwd: root, stdio: 'pipe' },
    ),
  ).not.toThrow()
}

describe('executable binding generator', () => {
  it('registers and dry-runs the frozen generated step independently', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'appraise-binding-generator-'))
    try {
      const runtimeImport = pathToFileURL(path.resolve('packages/cucumber-runtime/dist/index.js')).href
      const source = generateExecutableBindings({
        runtimeImport,
        selectors: {},
        sealedDefinitions,
        extensionModules: {},
        bindings: [
          {
            caseId: 'case',
            steps: [{ id: 'step', keywordText: 'When it runs', invocation: reloadInvocation }],
          },
        ],
      })
      expect(source).toContain('dispatchStepInvocation')
      expect(source).toContain('sealedDefinitions')
      expect(source).toContain("name.startsWith('locator_')")
      expect(source).toContain("name.slice('locator_'.length)")
      expect(source).not.toContain("case 'browser.navigation.reload@1'")
      expect(source).toContain('registrations["When"]')
      expect(source).not.toContain('dispatchWithValueFreeEditFailure')
      await expectGeneratedBindingToDryRun(root, source, 'Feature: Test\n  Scenario: Run\n    When it runs\n')
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('formats only direct managed edit execution failures without the driver message, stack or cause', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'appraise-binding-edit-failure-'))
    try {
      const definitions = ['browser.forms.fill', 'browser.input.clear', 'browser.navigation.reload'].map(id => {
        const definition = builtInStepDefinitions.find(item => item.identity.id === id)!
        const step = { ...definition.identity, definitionHash: computeStepReferenceHash(definition) }
        return { step, definition }
      })
      const runtime = pathToFileURL(path.join(root, 'runtime.mjs')).href
      await fs.writeFile(
        path.join(root, 'runtime.mjs'),
        `export const handlers = []
export function When(_expression, handler) { handlers.push(handler) }
export { When as Given, When as Then }
export function dispatchStepInvocation(input) { throw input.context.world.driverError }
`,
      )
      await fs.writeFile(
        path.join(root, 'bindings.mjs'),
        generateExecutableBindings({
          bindings: [
            {
              steps: definitions.map(({ step }, index) => ({
                keywordText: 'When step ' + index,
                invocation: { step, inputs: {} },
              })),
            },
          ],
          selectors: {},
          sealedDefinitions: definitions,
          extensionModules: {},
          runtimeImport: runtime,
        }),
      )
      await import(/* @vite-ignore */ pathToFileURL(path.join(root, 'bindings.mjs')).href)
      const { handlers } = await import(/* @vite-ignore */ runtime)
      const marker = 'synthetic-edit-sentinel-雪'
      const driverError = Object.assign(new Error(marker, { cause: new Error(marker) }), {
        name: 'OperationExecutionError',
        code: 'operation_execution_failed',
      })
      for (const handler of handlers.slice(0, 2)) {
        const failure = await handler.call({ driverError }).catch((error: Error) => error)
        expect(failure).toMatchObject({
          name: 'OperationExecutionError',
          code: 'operation_execution_failed',
          message:
            'The approved text edit could not be completed. Check that the target is present, visible, enabled and editable.',
        })
        expect(failure).not.toBe(driverError)
        expect(failure.stack.includes(marker)).toBe(false)
        expect(failure.cause).toBeUndefined()
      }
      await expect(handlers[2].call({ driverError })).rejects.toBe(driverError)
      const cardinality = Object.assign(new Error('The reviewed selector matched two elements.'), {
        name: 'OperationExecutionError',
        code: 'operation_locator_cardinality',
      })
      await expect(handlers[0].call({ driverError: cardinality })).rejects.toBe(cardinality)
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('registers repeated equivalent phrases once so the dry-run remains unambiguous', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'appraise-binding-generator-repeated-'))
    try {
      const runtimeImport = pathToFileURL(path.resolve('packages/cucumber-runtime/dist/index.js')).href
      const repeatedStep = (keyword: 'When' | 'And') => ({
        invocation: {
          ...reloadInvocation,
          presentation: { keyword, description: 'the page reloads' },
        },
      })
      const source = generateExecutableBindings({
        runtimeImport,
        selectors: {},
        sealedDefinitions,
        extensionModules: {},
        bindings: [
          {
            caseId: 'case',
            steps: [
              { id: 'first', keywordText: 'When the page reloads', ...repeatedStep('When') },
              { id: 'second', keywordText: 'And the page reloads', ...repeatedStep('And') },
            ],
          },
        ],
      })
      expect(source).toContain('registeredExpressions')
      expect(source.match(/registrations\["When"\]/g)).toHaveLength(1)
      await expectGeneratedBindingToDryRun(
        root,
        source,
        'Feature: Test\n  Scenario: Run\n    When the page reloads\n    And the page reloads\n',
      )
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('rejects a repeated phrase with different executable inputs', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'appraise-binding-generator-conflict-'))
    try {
      const runtimeImport = pathToFileURL(path.resolve('packages/cucumber-runtime/dist/index.js')).href
      const source = generateExecutableBindings({
        runtimeImport,
        selectors: {},
        sealedDefinitions,
        extensionModules: {},
        bindings: [
          {
            caseId: 'case',
            steps: [
              { id: 'first', keywordText: 'When the page reloads', invocation: reloadInvocation },
              {
                id: 'second',
                keywordText: 'And the page reloads',
                invocation: { ...reloadInvocation, inputs: { unexpected: true } },
              },
            ],
          },
        ],
      })
      await Promise.all([
        fs.mkdir(path.join(root, 'features')),
        fs.mkdir(path.join(root, 'bindings')),
        fs.mkdir(path.join(root, 'reports')),
      ])
      await Promise.all([
        fs.writeFile(
          path.join(root, 'features/test.feature'),
          'Feature: Test\n  Scenario: Run\n    When the page reloads\n    And the page reloads\n',
        ),
        fs.writeFile(path.join(root, 'bindings/test.mjs'), source),
        fs.writeFile(
          path.join(root, 'cucumber.mjs'),
          "export default { paths: ['features/test.feature'], import: ['bindings/test.mjs'], format: ['json:reports/test.json'], publishQuiet: true }\n",
        ),
      ])
      expect(() =>
        execFileSync(
          process.execPath,
          [path.resolve('node_modules/@cucumber/cucumber/bin/cucumber.js'), '--config', 'cucumber.mjs', '--dry-run'],
          { cwd: root, stdio: 'pipe' },
        ),
      ).toThrow()
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })
})
