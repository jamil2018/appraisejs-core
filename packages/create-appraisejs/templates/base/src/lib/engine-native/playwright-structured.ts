import { z } from 'zod'
import { fixtureReference } from './playwright-artifact-staging'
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
const stored = z.object({ $stored: z.string().regex(/^[A-Za-z_][\w.-]{0,99}$/) }).strict()
const textOrStored = z.union([text, stored])
const fileReference = z.string().regex(fixtureReference)
const eventInit = z
  .object({
    bubbles: z.boolean().optional(),
    cancelable: z.boolean().optional(),
    composed: z.boolean().optional(),
    clientX: integer(0, 10000).optional(),
    clientY: integer(0, 10000).optional(),
    button: integer(0, 4).optional(),
    buttons: integer(0, 31).optional(),
    key: text.optional(),
    code: text.optional(),
    altKey: z.boolean().optional(),
    ctrlKey: z.boolean().optional(),
    metaKey: z.boolean().optional(),
    shiftKey: z.boolean().optional(),
    detail: z.union([text, z.number().finite(), z.boolean(), z.null()]).optional(),
  })
  .strict()
const screenshotOptions = {
  animations: z.enum(['disabled', 'allow']).optional(),
  caret: z.enum(['hide', 'initial']).optional(),
  omitBackground: z.boolean().optional(),
  quality: integer(0, 100).optional(),
  scale: z.enum(['css', 'device']).optional(),
  timeout,
  type: z.enum(['png', 'jpeg']).optional(),
}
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
type Contract = {
  args: z.ZodType
  options: z.ZodType
  body: string
  stateful?: boolean
  fixtures?: boolean
  touch?: boolean
  media?: boolean
}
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
  dispatchEvent: {
    args: z.union([
      z.tuple([z.string().regex(/^[A-Za-z][A-Za-z0-9:_-]{0,63}$/)]),
      z.tuple([z.string().regex(/^[A-Za-z][A-Za-z0-9:_-]{0,63}$/), eventInit]),
    ]),
    options: options({ timeout }),
    body: 'await page.locator(input.elementName).dispatchEvent(input.args[0],input.args[1],input.options)',
  },

  fill: {
    args: z.tuple([textOrStored]),
    options: options({ force, timeout }),
    stateful: true,
    body: "const arg=typeof input.args[0]==='string'?input.args[0]:readVariable(state,input.args[0].$stored); await page.locator(input.elementName).fill(arg,input.options)",
  },
  focus: locator('focus', noArgs, options({ timeout })),
  hover: locator('hover', noArgs, options({ force, modifiers, position, timeout })),
  press: {
    args: z.tuple([textOrStored]),
    options: options({ delay, timeout }),
    stateful: true,
    body: "const arg=typeof input.args[0]==='string'?input.args[0]:readVariable(state,input.args[0].$stored); await page.locator(input.elementName).press(arg,input.options)",
  },
  pressSequentially: {
    args: z.tuple([textOrStored]),
    options: options({ delay, timeout }),
    stateful: true,
    body: "const arg=typeof input.args[0]==='string'?input.args[0]:readVariable(state,input.args[0].$stored); await page.locator(input.elementName).pressSequentially(arg,input.options)",
  },
  scrollIntoViewIfNeeded: locator('scrollIntoViewIfNeeded', noArgs, options({ timeout })),
  selectOption: locator(
    'selectOption',
    z.tuple([z.union([selectValue, z.array(selectValue).max(20)])]),
    options({ force, timeout }),
    true,
  ),
  selectText: locator('selectText', noArgs, options({ force, timeout })),
  setInputFiles: {
    args: z.tuple([z.union([fileReference, z.array(fileReference).min(1).max(16)])]),
    options: options({ timeout, noWaitAfter: z.boolean().optional() }),
    fixtures: true,
    body: "if(new URL(page.url()).origin!==new URL(baseURL).origin)throw Error('Upload outside selected environment.'); const values=Array.isArray(input.args[0])?input.args[0]:[input.args[0]]; await page.locator(input.elementName).setInputFiles(values.map(reviewedFixturePayload),input.options)",
  },
  tap: { ...locator('tap', noArgs, options({ force, modifiers, position, timeout })), touch: true },
  screenshot: {
    args: noArgs,
    options: options(screenshotOptions),
    media: true,
    body: "const target=page.locator(input.elementName); const box=await target.boundingBox(); if(!box)throw Error('Screenshot target unavailable.'); const ratio=await page.evaluate(()=>devicePixelRatio); if(box.width*box.height*ratio*ratio>16*1024*1024)throw Error('Screenshot pixel limit exceeded.'); const bytes=await target.screenshot(input.options); if(bytes.length>16*1024*1024)throw Error('Screenshot byte limit exceeded.')",
  },

  uncheck: locator('uncheck', noArgs, options({ force, position, timeout })),
}
const pageMethods: Record<string, Contract> = {
  goBack: { args: noArgs, options: options({ timeout, waitUntil }), body: 'await page.goBack(input.options)' },
  goForward: { args: noArgs, options: options({ timeout, waitUntil }), body: 'await page.goForward(input.options)' },
  screenshot: {
    args: noArgs,
    options: options({ ...screenshotOptions, fullPage: z.boolean().optional() }),
    media: true,
    body: "const pixels=await page.evaluate(()=>Math.max(document.documentElement.scrollWidth,innerWidth)*Math.max(document.documentElement.scrollHeight,innerHeight)*devicePixelRatio*devicePixelRatio); if(pixels>16*1024*1024)throw Error('Screenshot pixel limit exceeded.'); const bytes=await page.screenshot(input.options); if(bytes.length>16*1024*1024)throw Error('Screenshot byte limit exceeded.')",
  },

  goto: {
    args: z.tuple([path]),
    options: options({ timeout, waitUntil, referer: path.optional() }),
    body: "const target=new URL(input.args[0],baseURL); if(target.origin!==new URL(baseURL).origin)throw Error('Structured navigation is outside the selected environment.'); const opts={...input.options,...(input.options.referer?{referer:new URL(input.options.referer,baseURL).href}:{})}; await page.goto(target.href,opts)",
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
 * methods, unsafe refs and filesystem targets fail here. The runtime receives no method name
 * or JSON argument strings and contains no generic dispatcher. */
export function prepareStructuredPlaywrightInvocation(
  id: string,
  raw: unknown,
): {
  implementation: PlaywrightNativeFunction
  inputs: Record<string, unknown>
  stateful: boolean
  fixtureRefs: string[]
  touch: boolean
  media: boolean
} {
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
  const fixtureRefs: string[] = []
  if (contract.fixtures) {
    if (!Array.isArray(args)) throw Error('Invalid structured file binding arguments.')
    const references = Array.isArray(args[0]) ? args[0] : [args[0]]
    if (!references.every(value => typeof value === 'string'))
      throw Error('Structured file binding requires string references.')
    fixtureRefs.push(...references)
  }
  const name =
    'structured' + (isLocator ? 'Locator' : 'Page') + input.operation[0].toUpperCase() + input.operation.slice(1)
  return {
    implementation: { name, body: contract.body, mutates: true },
    stateful: !!contract.stateful,
    fixtureRefs,
    touch: !!contract.touch,
    media: !!contract.media,
    inputs: { ...(isLocator ? { elementName: input.elementName } : {}), args, options: validatedOptions },
  }
}
