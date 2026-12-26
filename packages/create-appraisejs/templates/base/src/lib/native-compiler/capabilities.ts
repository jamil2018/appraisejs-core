import { z } from 'zod'
import { pageCapabilities } from './page-capabilities'
import { storageCapabilities } from './storage'
import {
  checkedElement,
  editableElement,
  emptyElement,
  enabledElement,
  focusedElement,
  strictLocatorCapabilities,
  supportsEditableSelector,
  supportsEnabledSelector,
} from './strict-locator'

export const nativeOperation = {
  navigate: 'browser.navigation.navigate.to.environment.base.url',
  reload: 'browser.navigation.reload',
  title: 'browser.browser.assertion.assert.page.title',
  fullUrl: 'browser.browser.assertion.assert.full.url',
  urlContains: 'browser.browser.assertion.assert.url.contains',
  text: 'browser.assertions.text',
  waitMilliseconds: 'browser.waits.timeout',
  waitSeconds: 'browser.waits.duration',
} as const

export type CompilerVersion = '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | '10' | '11'
type Capability = {
  id: string
  parameters: readonly string[]
  compilerVersion: CompilerVersion
  locator?: string
  locatorCardinality?: 'collection'
}
const nativeCapabilities: readonly Capability[] = [
  { id: nativeOperation.navigate, parameters: [], compilerVersion: '1' },
  { id: nativeOperation.reload, parameters: [], compilerVersion: '1' },
  { id: nativeOperation.title, parameters: ['expected'], compilerVersion: '1' },
  { id: nativeOperation.text, parameters: ['target', 'text'], compilerVersion: '4', locator: 'target' },
  { id: nativeOperation.fullUrl, parameters: ['expected'], compilerVersion: '2' },
  { id: nativeOperation.urlContains, parameters: ['expected'], compilerVersion: '2' },
  ...storageCapabilities,
  ...strictLocatorCapabilities,
  ...pageCapabilities,
  { id: nativeOperation.waitMilliseconds, parameters: ['timeout'], compilerVersion: '3' },
  { id: nativeOperation.waitSeconds, parameters: ['duration'], compilerVersion: '3' },
]

const stringInput = z.string().max(2000)
export const nativeCssSelector = z.string().regex(/^(?:[.#][A-Za-z_][A-Za-z0-9_-]*|[a-z][a-z0-9-]*)$/)
function inputSchema({ id, locator }: Capability, name: string) {
  if (id === nativeOperation.waitMilliseconds) return z.number().finite().min(0).max(300000)
  if (id === nativeOperation.waitSeconds) return z.number().finite().min(0).max(300)
  if (name === locator) {
    if (id === enabledElement) return nativeCssSelector.refine(supportsEnabledSelector)
    if (id === editableElement) return nativeCssSelector.refine(supportsEditableSelector)
    return nativeCssSelector
  }
  if (
    [emptyElement, focusedElement, enabledElement, editableElement].some(operation => id === operation) &&
    name === 'expected'
  )
    return z.boolean()
  if (id === checkedElement && name === 'checked') return z.boolean()
  if (locator && ['shouldContain', 'shouldEqual', 'shouldHave'].includes(name)) return z.boolean()
  return stringInput
}

// The prepared-manifest check and the native compiler accept the same reviewed literal packet.
export const nativeContracts = new Map(
  nativeCapabilities.map(entry => [
    entry.id,
    {
      ...entry,
      managed: true,
      inputs: z.object(Object.fromEntries(entry.parameters.map(name => [name, inputSchema(entry, name)]))).strict(),
    },
  ]),
)
