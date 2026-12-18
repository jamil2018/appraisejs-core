import type { Page } from 'playwright'
import type { BrowserOperationContext } from './operations/browser-handlers.ts'
import { deriveTerm, type PublicExample, type SearchVariant } from './public-examples.ts'
import { publicTerm } from './verified-navigation.ts'

export type DataRule = {
  source: 'public'
  articlesOnly: boolean
  first: boolean
  variant: SearchVariant | 'BODY_WORD'
  role?: PublicExample['role']
  different?: true
  setup?: 'FIRST' | 'TYPO'
}

export function selectPublicData(rule: DataRule, examples: PublicExample[], absent?: string) {
  if (rule.source !== 'public') return
  const negative = ['NO_MATCH', 'PUNCTUATION', 'LONG_TERM'].includes(rule.variant)
  const firstPublicTitle = examples.find(item => item.role !== 'option' && publicTerm(item.title))?.title
  const candidates = rule.different
    ? examples.filter(item => item.title !== firstPublicTitle)
    : rule.first
      ? examples.slice(0, 1)
      : examples
  for (const item of candidates) {
    if (item.role === 'option' || (rule.role && item.role !== rule.role) || !publicTerm(item.title)) continue
    if (item.word && item.title.toLowerCase().includes(item.word.toLowerCase())) continue
    const base = negative ? absent : item.title
    if (!base) return
    const query = rule.variant === 'BODY_WORD' ? item.word : deriveTerm(rule.variant, base)
    if (
      !query ||
      !publicTerm(query) ||
      query.length > 80 ||
      (query === base && rule.variant !== 'MATCH' && rule.variant !== 'NO_MATCH')
    )
      continue
    return { query, expected: negative ? undefined : item.title, title: item.title, role: item.role }
  }
}

type ResolvedStep = {
  operation: string
  input?: { name: 'value' | 'elementText'; approved: string; current: string }
  result?: { approved: string; current: string }
}

// A fresh guarded page is created per scenario. Only its next sealed operation
// can consume this value. No interpolation, globals or authored references.
const steps = new WeakMap<Page, ResolvedStep>()
export function bindVerifiedStep(page: Page, binding: ResolvedStep) {
  steps.set(page, binding)
}

export function resolveVerifiedStep(operation: string, context: BrowserOperationContext): BrowserOperationContext {
  const binding = steps.get(context.world.page)
  if (!binding) return context
  steps.delete(context.world.page)
  const { input, result } = binding
  if (operation !== binding.operation + '@1' || (input && context.inputs[input.name] !== input.approved))
    throw new Error('The reviewed Journey operation changed.')
  const resolved = input ? { ...context, inputs: { ...context.inputs, [input.name]: input.current } } : context
  if (!result) return resolved
  const selector = (reference: unknown) => {
    if (context.resolveSelector?.(reference) !== 'css=' + result.approved)
      throw new Error('The reviewed Journey result binding changed.')
    return 'css=' + result.current
  }
  return {
    ...resolved,
    resolveSelector: selector,
    resolveLocator: reference => context.world.page.locator(selector(reference)),
  }
}
