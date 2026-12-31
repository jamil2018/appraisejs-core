import { z } from 'zod'
import { validateNativeCatalogInputs, type PlaywrightNativeFunction } from './playwright-coverage'

export const structuredLocatorId = 'browser.structured.operations.run.structured.locator.operation'
export const structuredPageId = 'browser.structured.operations.run.structured.page.operation'
export const isStructuredPlaywrightOperation = (id: string) => id === structuredLocatorId || id === structuredPageId
const integer = (min: number, max: number) => z.number().finite().int().min(min).max(max)
const timeout = integer(1, 30000).optional()
const force = z.boolean().optional()
const position = z
  .object({ x: integer(0, 10000), y: integer(0, 10000) })
  .strict()
  .optional()
const delay = integer(0, 2000).optional()
const modifiers = z
  .array(z.enum(['Alt', 'Control', 'ControlOrMeta', 'Meta', 'Shift']))
  .max(5)
  .optional()
const button = z.enum(['left', 'middle', 'right']).optional()
const text = z.string().max(2000)
const sensitiveTarget =
  /pass(?:word|code|phrase)|passwd|secret|token|credential|authorization|api[_ -]?key|session[_ -]?id|(?:^|[^a-z])(?:otp|pin|cvv|pwd)(?:$|[^a-z])/i
const state = z.enum(['load', 'domcontentloaded', 'networkidle'])
const waitUntil = z.enum(['load', 'domcontentloaded', 'networkidle', 'commit']).optional()
const path = z
  .string()
  .min(1)
  .max(2000)
  .regex(/^\/(?!\/)[^?\x23\\]*$/)
  .refine(value => !value.includes('*') && !value.includes('[') && !value.includes(']'))
const selectValue = z.union([
  text,
  z.object({ value: text }).strict(),
  z.object({ label: text }).strict(),
  z.object({ index: integer(0, 10000) }).strict(),
])
type Contract = { args: z.ZodType; options: z.ZodType; body: string }
const locator = (method: string, args: z.ZodType, options: z.ZodType, takesArg = false): Contract => ({
  args,
  options,
  body: `await page.locator(input.elementName).${method}(${takesArg ? 'input.args[0], ' : ''}input.options)`,
})
const options = (shape: Record<string, z.ZodType> = {}) => z.object(shape).strict()
const noArgs = z.tuple([])
const locatorMethods: Record<string, Contract> = {
  blur: locator('blur', noArgs, options({ timeout })),
  check: locator('check', noArgs, options({ force, position, timeout })),
  click: locator(
    'click',
    noArgs,
    options({ button, clickCount: integer(1, 5).optional(), delay, force, modifiers, position, timeout }),
  ),
  dblclick: locator('dblclick', noArgs, options({ button, delay, force, modifiers, position, timeout })),
  fill: locator('fill', z.tuple([text]), options({ force, timeout }), true),
  focus: locator('focus', noArgs, options({ timeout })),
  hover: locator('hover', noArgs, options({ force, modifiers, position, timeout })),
  press: locator('press', z.tuple([text]), options({ delay, timeout }), true),
  pressSequentially: locator('pressSequentially', z.tuple([text]), options({ delay, timeout }), true),
  scrollIntoViewIfNeeded: locator('scrollIntoViewIfNeeded', noArgs, options({ timeout })),
  selectOption: locator(
    'selectOption',
    z.tuple([z.union([selectValue, z.array(selectValue).max(20)])]),
    options({ force, timeout }),
    true,
  ),
  selectText: locator('selectText', noArgs, options({ force, timeout })),
  uncheck: locator('uncheck', noArgs, options({ force, position, timeout })),
}
const pageMethods: Record<string, Contract> = {
  goto: {
    args: z.tuple([path]),
    options: options({ timeout, waitUntil }),
    body: "const target=new URL(input.args[0],baseURL); if(target.origin!==new URL(baseURL).origin)throw Error('Structured navigation is outside the selected environment.'); await page.goto(target.href,input.options)",
  },
  reload: { args: noArgs, options: options({ timeout, waitUntil }), body: 'await page.reload(input.options)' },
  setViewportSize: {
    args: z.tuple([z.object({ width: integer(1, 7680), height: integer(1, 4320) }).strict()]),
    options: options(),
    body: 'await page.setViewportSize(input.args[0])',
  },
  waitForLoadState: {
    args: z.union([noArgs, z.tuple([state])]),
    options: options({ timeout }),
    body: 'await page.waitForLoadState(input.args[0],input.options)',
  },
  waitForTimeout: {
    args: z.tuple([integer(0, 30000)]),
    options: options(),
    body: 'await page.waitForTimeout(input.args[0])',
  },
  waitForURL: {
    args: z.tuple([path]),
    options: options({ timeout, waitUntil }),
    body: 'await page.waitForURL(url=>url.origin===new URL(baseURL).origin && url.pathname===input.args[0],input.options)',
  },
}
export const nativeStructuredLocatorMethods = Object.freeze(Object.keys(locatorMethods).sort())
export const nativeStructuredPageMethods = Object.freeze(Object.keys(pageMethods).sort())

/** Preparation-time specialization: arbitrary methods, JSON options, deferred
 * refs and filesystem targets fail here. The runtime receives no method name
 * or JSON argument strings and contains no generic dispatcher. */
export function prepareStructuredPlaywrightInvocation(
  id: string,
  raw: unknown,
): { implementation: PlaywrightNativeFunction; inputs: Record<string, unknown> } {
  if (!isStructuredPlaywrightOperation(id)) throw Error('Unknown structured native Action.')
  const input = validateNativeCatalogInputs(id, raw)
  const isLocator = id === structuredLocatorId
  const methods = isLocator ? locatorMethods : pageMethods
  if (typeof input.operation !== 'string' || !Object.hasOwn(methods, input.operation))
    throw Error('Unsupported structured native method.')
  if (
    isLocator &&
    ['fill', 'press', 'pressSequentially'].includes(input.operation) &&
    sensitiveTarget.test(String(input.elementName))
  )
    throw Error('Sensitive fields are not supported by structured literal inputs.')
  const contract = methods[input.operation]
  const args = contract.args.parse(JSON.parse(String(input.argumentsJson)))
  const validatedOptions = contract.options.parse(JSON.parse(String(input.optionsJson)))
  const name =
    'structured' + (isLocator ? 'Locator' : 'Page') + input.operation[0].toUpperCase() + input.operation.slice(1)
  return {
    implementation: { name, body: contract.body, mutates: true },
    inputs: { ...(isLocator ? { elementName: input.elementName } : {}), args, options: validatedOptions },
  }
}
