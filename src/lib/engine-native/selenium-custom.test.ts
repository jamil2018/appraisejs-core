import { describe, expect, it } from 'vitest'
import { prepareSeleniumArtifact } from './selenium'
import {
  validateSeleniumActionModule,
  generateSeleniumActionContract,
  prepareSeleniumReviewedExtension,
} from './selenium-custom-action'
import { customSeleniumFixture } from './selenium-custom-fixture'

describe('reviewed native Selenium custom Action', () => {
  it('retains original TS and compiled module bytes and invokes exact reviewed binding', () => {
    const { extension, plan } = customSeleniumFixture()
    const result = prepareSeleniumArtifact(plan)
    expect(prepareSeleniumArtifact(plan)).toEqual(result)
    const original = result.files.find(file => file.path.endsWith('/handler.ts'))!
    const compiled = result.files.find(file => file.path.endsWith('/handler.mjs'))!
    expect(original.source).toBe(extension.source)
    expect(compiled.source).toBe(extension.compiledSource)
    expect(result.files.find(file => file.path.endsWith('/contract.ts'))!.source).toContain(
      "import type { WebDriver, WebElement } from 'selenium-webdriver'",
    )
    expect(generateSeleniumActionContract(extension.definition)).toContain(
      'resolveLocator(reference: string): Promise<WebElement>',
    )
    expect(result.files.find(file => file.path.endsWith('.test.cjs'))!.source).toContain('actions.runReviewedAction')
    expect(result.stepMappings.at(-1)?.action).toEqual(extension.action)
    expect(result.files.find(file => file.path === 'package.json')!.source).toContain('@types/selenium-webdriver')
    expect(() => prepareSeleniumArtifact({ ...plan, changesData: false })).toThrow(/changesData/)
  })
  it('rejects mutated source, compiled content, foreign engine, absent or mismatched reviewed identity and locator scope', () => {
    const { extension, plan } = customSeleniumFixture()
    expect(() => prepareSeleniumReviewedExtension({ ...extension, source: extension.source + ' ' })).toThrow(/hash/)
    expect(() =>
      prepareSeleniumReviewedExtension({ ...extension, compiledSource: extension.compiledSource + ' ' }),
    ).toThrow(/hash/)
    expect(() => prepareSeleniumReviewedExtension({ ...extension, engine: 'playwright' as 'selenium' })).toThrow()
    expect(() =>
      prepareSeleniumReviewedExtension({ ...extension, action: { ...extension.action, version: '2' } }),
    ).toThrow(/identity/)
    expect(() => prepareSeleniumArtifact({ ...plan, reviewedExtensions: [] })).toThrow(/binding required/)
    expect(() =>
      prepareSeleniumArtifact({ ...plan, reviewedExtensions: [{ ...extension, locatorBindings: {} }] }),
    ).toThrow(/locator binding/)
    expect(() => prepareSeleniumArtifact({ ...plan, reviewedExtensions: [extension, extension] })).toThrow(/Duplicate/)
  })
  it('allows only reviewed driver-related imports and prohibits other globals or top-level execution', () => {
    const invalid = [
      "import fs from 'node:fs'; export const handler=async()=>({})",
      "import {Builder} from 'selenium-webdriver'; export const handler=async()=>({})",
      "import x from '@playwright/test'; export const handler=async()=>({})",
      "export const handler=async()=>{await import('node:fs');return {}}",
      'export const handler=async()=>{return process.env}',
      "console.log('top level'); export const handler=async()=>({})",
      'export const handler=()=>({})',
    ]
    for (const source of invalid) expect(() => validateSeleniumActionModule(source, 'handler', 'js')).toThrow()
    expect(() =>
      validateSeleniumActionModule(
        "import assert from 'node:assert/strict';import {By,Key,until} from 'selenium-webdriver';export const handler=async()=>({})",
        'handler',
        'js',
      ),
    ).not.toThrow()
  })
})
