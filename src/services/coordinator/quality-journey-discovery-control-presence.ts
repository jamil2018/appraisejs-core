import { z } from 'zod'

const presenceSchema = z
  .object({
    emailInput: z.boolean(),
    passwordInput: z.boolean(),
    submitControl: z.boolean(),
    heading: z.boolean(),
    searchField: z.literal(true).optional(),
    headerSearch: z.literal(true).optional(),
    searchButton: z.literal(true).optional(),
    searchForm: z.literal(true).optional(),
    results: z.literal(true).optional(),
  })
  .strict()
export type DiscoveryControlPresence = z.infer<typeof presenceSchema>
export type DiscoveryControlPresenceSnapshot = Readonly<{
  documentIdentity: string
  presence: DiscoveryControlPresence
}>

/** Static isolated-world program. It returns only presence flags, scans at most 512 elements, and never reads
 * field values, titles, text, markup, locations, storage or credentials. No caller supplies code/selectors.
 */
export const discoveryControlPresenceExpression = `(() => {
  const presence = { emailInput: false, passwordInput: false, submitControl: false, heading: false };
  if (!document.documentElement) return presence;
  const walker = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_ELEMENT);
  let element = walker.currentNode;
  for (let visited = 0; element && visited < 512; visited++, element = walker.nextNode()) {
    if (!element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true, contentVisibilityAuto: true })) continue;
    if (element.matches('input[type="email"]')) presence.emailInput = true;
    if (element.matches('input[type="password"]')) presence.passwordInput = true;
    if (element.matches('button:not([type]),button[type="submit"],input[type="submit"]')) presence.submitControl = true;
    if (element.matches('input[type="search"],input[role="searchbox"],input[placeholder*="search" i],input[aria-label*="search" i]')) {
      presence.searchField = true;
      if (element.closest('header,[role="banner"]')) presence.headerSearch = true;
      if (element.closest('form')) presence.searchForm = true;
    }
    if (element.matches(':is(button,[role="button"])[aria-label*="search" i],input[type="submit"][value="Search" i]')) presence.searchButton = true;
    if (element.matches('[aria-label="Search results" i],[role="region"][aria-label="Results" i]')) presence.results = true;
    if (element.matches('h1,h2,h3,h4,h5,h6')) presence.heading = true;
  }
  return presence;
})()`

export function parseDiscoveryControlPresence(value: unknown): DiscoveryControlPresence {
  return presenceSchema.parse(value)
}

const controlFacts = {
  email: 'Appraise observed a visible email input in the captured target document.',
  password: 'Appraise observed a visible password input in the captured target document.',
  submit: 'Appraise observed a visible submit control in the captured target document.',
  headerSearch: 'The page header has a visible search field.',
  search: 'The page has a visible search field.',
  form: 'A visible search field is inside a form.',
  button: 'The page has a visible search button.',
  results: 'The page has a visible results section.',
  heading: 'Appraise observed a visible heading in the captured target document.',
}

// Receipts also contain the target URL and access metadata. Only project known presence facts.
const knownControlFacts = new Set(Object.values(controlFacts))
export function capturedControlFacts(facts: string[]) {
  return facts.filter(fact => knownControlFacts.has(fact))
}

export function discoveryControlPresenceFacts(presence: DiscoveryControlPresence): string[] {
  const parsed = presenceSchema.parse(presence)
  return [
    ...(parsed.emailInput ? [controlFacts.email] : []),
    ...(parsed.passwordInput ? [controlFacts.password] : []),
    ...(parsed.submitControl ? [controlFacts.submit] : []),
    ...(parsed.searchField ? [parsed.headerSearch ? controlFacts.headerSearch : controlFacts.search] : []),
    ...(parsed.searchForm ? [controlFacts.form] : []),
    ...(parsed.searchButton ? [controlFacts.button] : []),
    ...(parsed.results ? [controlFacts.results] : []),
    ...(parsed.heading ? [controlFacts.heading] : []),
  ]
}
