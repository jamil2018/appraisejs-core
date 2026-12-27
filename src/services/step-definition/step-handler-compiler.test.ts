import { expect, it } from 'vitest'
import { checkHandlerTypes } from './step-handler-compiler'

it('retains unannotated Node handlers and built-in buffer types', () => {
  const source = "export const handler = async input => ({ message: Buffer.from(input.name).toString('utf8') })"
  expect(checkHandlerTypes(source, '', false)).toEqual([])
})

it('resolves the installed browser declarations and reports mistakes in their use', () => {
  const source = "import type { Page } from '@playwright/test'\nexport const read = (page: Page) => page.title()"
  expect(checkHandlerTypes(source, '', true)).toEqual([])
  expect(checkHandlerTypes(source.replace('title()', 'missingTitle()'), '', true)).toEqual([
    expect.stringContaining("Property 'missingTitle' does not exist on type 'Page'"),
  ])
})

it('keeps the current generated contract separate from previous checks', () => {
  const source =
    "import type { StepHandler } from './contract.js'\nexport const handler: StepHandler = async input => input.name"
  const contract = 'export type StepHandler = (input: {name: string}) => Promise<string>'
  expect(checkHandlerTypes(source, contract, false)).toEqual([])
  expect(checkHandlerTypes(source, contract.replace('name: string', 'name: number'), false)).toEqual([
    expect.stringContaining("Type 'Promise<number>' is not assignable to type 'Promise<string>'"),
  ])
  expect(checkHandlerTypes(source, contract, false)).toEqual([])
})
