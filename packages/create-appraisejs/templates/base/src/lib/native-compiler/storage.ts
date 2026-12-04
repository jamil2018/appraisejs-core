import { z } from 'zod'
import type { NativeTarget } from './compiler'

const setLocal = 'browser.browser.state.set.local.storage.value'
const setSession = 'browser.browser.state.set.session.storage.value'
const assertLocal = 'browser.browser.assertion.assert.local.storage.value'
const assertSession = 'browser.browser.assertion.assert.session.storage.value'
const clear = 'browser.browser.state.clear.web.storage'

export const storageCapabilities = [
  { id: setLocal, parameters: ['key', 'value'], compilerVersion: '3' },
  { id: setSession, parameters: ['key', 'value'], compilerVersion: '3' },
  { id: assertLocal, parameters: ['key', 'expected'], compilerVersion: '3' },
  { id: assertSession, parameters: ['key', 'expected'], compilerVersion: '3' },
  { id: clear, parameters: [], compilerVersion: '3' },
] as const

const literalString = z.string().max(2000)
const setInput = z.object({ key: literalString, value: literalString }).strict()
const assertInput = z.object({ key: literalString, expected: literalString }).strict()
const emptyInput = z.object({}).strict()

/** Bind reviewed literals as driver arguments. Compare in the page so the runtime never receives the stored value. */
export function emitStorageStep(id: string, inputs: Record<string, unknown>, target: NativeTarget): string {
  const evaluate = target === 'playwright' ? 'page.evaluate' : 'driver.executeScript'
  const origin = 'new URL(baseUrl).origin'
  const checkOrigin = "if (location.origin !== origin) throw new Error('scope')"
  if (id === clear) {
    emptyInput.parse(inputs)
    return `await ${evaluate}(function (origin) {
      ${checkOrigin}
      localStorage.clear()
      sessionStorage.clear()
    }, ${origin})`
  }
  const storage = id === setLocal || id === assertLocal ? 'localStorage' : 'sessionStorage'
  if (id === setLocal || id === setSession) {
    const { key, value } = setInput.parse(inputs)
    return `await ${evaluate}(function ([origin, key, value]) {
      ${checkOrigin}
      ${storage}.setItem(key, value)
    }, [${origin}, ${JSON.stringify(key)}, ${JSON.stringify(value)}])`
  }
  if (id === assertLocal || id === assertSession) {
    const { key, expected } = assertInput.parse(inputs)
    return `const expected = ${JSON.stringify(expected)}
    const matched = await ${evaluate}(function ([origin, key, expected]) {
      ${checkOrigin}
      return (${storage}.getItem(key) ?? '') === expected
    }, [${origin}, ${JSON.stringify(key)}, expected])
    return { status: matched ? 'PASSED' : 'FAILED', expected, observed: matched ? 'The stored value matched the approved expectation.' : 'The stored value did not match the approved expectation.' }`
  }
  throw new Error(`Unsupported native storage operation ${id}.`)
}
