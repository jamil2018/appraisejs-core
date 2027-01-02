import { canonicalContractJson } from '../catalog-contracts/canonical-json'
import { searchSteps, visitorStep, dynamicSearchPhrases, filterRecord } from './search-steps'
import { exampleKind, type SearchCase } from './behavior-cases'
import { approvedBinding } from './approved-browser-assertions'
import { coverageCheckSchema } from './scenario-contracts'
import { designProbeSchema, type DesignProbe } from './designer'

export type CoverageCharter = {
  requirements: { requirementId: string; statement: string }[]
  obligations?: {
    caseType?: string
    searchCase?: SearchCase
    obligationId?: string
    requirementId: string
    statement: string
    acceptanceSignals: string[]
  }[]
  scope?: { included: string[]; excluded: string[] }
  acceptanceSignals?: string[]
}

const search = /\b(search(?:es|ing|ed|box)?|quer(?:y|ies))\b/i
const empty =
  /\b(no[- ]match(?:es|ing)?|no (?:\w+ ){0,2}(?:match|results?|found)|zero results?|empty (?:state|results?))\b/i
const positive = /\b(match(?:es|ing)?|returns? results?|results? (?:appear|shown))\b/i
const display = /\b(visible|visibility|enabled|locate|displayed|present|appears?|shows?|see)\b/i
const interaction = /\b(enter|type|submit|press|run|perform|use|returns?|results?|matching|matches|filters?)\b/i
const words = (s: string): string[] => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []

/**
 * Criteria that only say “use the search” leave the choice of search box to Appraise, which must not pick one that an
 * Excluded line mentions. This only compares words, so it never overrules criteria that name their search box. Whether
 * the criteria themselves are in scope is for the person who approves them.
 */
export function excludedSearchField(charter: CoverageCharter, criteria: string, name: string) {
  const label = words(name).join(' ')
  if (!label) return false
  const quoted = (criteria.match(/"[^"“”]+"|“[^"“”]+”/g) ?? []).some(text => words(text).join(' ') === label)
  const text = ' ' + words(criteria).join(' ') + ' '
  const described = ['field', 'box', 'input'].some(kind => text.includes(` ${label} ${kind} `))
  const used = ['in', 'into', 'use', 'using'].some(verb =>
    [' ', ' the '].some(gap => criteria.includes(verb + gap + name)),
  )
  if (quoted || described || (used && name !== name.toLowerCase())) return false
  return !!charter.scope?.excluded.some(line => (' ' + words(line).join(' ') + ' ').includes(' ' + label + ' '))
}

/**
 * A criterion can name the page it is checked on: “On /cart, click …” or “Open /cart.” The rest of the
 * instruction keeps its ordinary meaning. Explicit search instructions carry their route separately.
 */
function pageInstruction(behavior: string) {
  if (explicitInstruction({ behavior })) return { rest: behavior }
  const [, on, action] = /^On (\/[a-zA-Z0-9_/-]*)(?: as a signed-out visitor)?, (.+)$/i.exec(behavior) ?? []
  if (on) return { page: on, rest: action[0].toUpperCase() + action.slice(1) }
  const [, open, check] =
    /^Open (\/[a-zA-Z0-9_/-]*)(?:\.|,? (?:and|then|and then) ((?:look for|find|check|see) .+))?$/i.exec(behavior) ?? []
  return open ? { page: open, rest: check ?? '' } : { rest: behavior }
}

export function criterionPage(criterion: { behavior: string }) {
  return pageInstruction(criterion.behavior).page
}

/** The exact text a named page must show, such as “Your cart is empty” for “Open /cart/empty.” */
export function pageText(criterion: { behavior: string; outcome: string }) {
  if (pageInstruction(criterion.behavior).rest) return
  return /^["“]([^"“”]+)["”] (?:appears|is (?:visible|shown|displayed))\.?$/i.exec(criterion.outcome)?.[1]
}

/** The approved text a criterion looks for, whether or not Appraise can look for it. */
export function criterionText(criterion: Criterion) {
  return (
    interactionIntent(criterion)?.expected ??
    /^["“]([^"“”]+)["”] (?:appears|is (?:visible|shown|displayed))\b/i.exec(criterion.outcome)?.[1]
  )
}

// A visibility check needs a named subject in the approved criteria. It
// cannot stand in for changing data, navigation, submission or other actions.
function passiveTarget(charter: CoverageCharter, id: string, name: string) {
  const outcomes = coverageCriteria(charter).filter(c => c.requirementId === id)
  if (outcomes.some(c => interactionIntent(c) || criterionPage(c))) return outcomes.some(c => passiveCriterion(c, name))
  const text = [
    charter.requirements.find(r => r.requirementId === id)?.statement,
    ...(charter.obligations ?? [])
      .filter(o => o.requirementId === id)
      .flatMap(o => [o.statement, ...o.acceptanceSignals]),
  ].join(' ')
  return outcomes.length > 0 && outcomes.every(c => display.test(c.outcome)) && passiveSubject(text, name)
}

export function passiveCriterion(criterion: Criterion, name: string) {
  return (
    display.test(criterion.outcome) &&
    passiveSubject(pageInstruction(criterion.behavior).rest + ' ' + criterion.outcome, name)
  )
}

function passiveSubject(text: string, name: string) {
  if (
    /\b(clicks?|submits?|press(?:es)?|enters?|types?|navigate[sd]?|open[sd]?|creates?|adds?|updates?|saves?|deletes?|removes?|pays?|purchases?|uploads?|downloads?|(?:filters?|sorts?)(?!\s+(?:controls?|buttons?|is|are|appears?|visible)\b)|redirects?|signs? in|logs? in)\b/i.test(
      text,
    )
  )
    return false
  return !!name && (' ' + words(text).join(' ') + ' ').includes(' ' + words(name).join(' ') + ' ')
}

export function matchesSearchField(text: string, name: string) {
  const subject = words(name).filter(w => !['search', 'find', 'for', 'the', 'a', 'site', 'query'].includes(w))
  const criteria = words(text)
  return (
    subject.every(w => criteria.includes(w)) ||
    criteria.every(w =>
      ['test', 'check', 'the', 'app', 'search', 'feature', 'functionality', 'a', 'user', 'can', 'use', 'for'].includes(
        w,
      ),
    )
  )
}

// Read the obligations belonging to this requirement. Global signals are only
// attributable without ambiguity when there is a single approved requirement.
export function searchNeeds(charter: CoverageCharter, id: string) {
  const requirement = charter.requirements.find(r => r.requirementId === id)
  if (!requirement) return
  const lines = [
    requirement.statement,
    ...(charter.obligations ?? [])
      .filter(o => o.requirementId === id)
      .flatMap(o => [o.statement, ...o.acceptanceSignals]),
    ...(charter.requirements.length === 1
      ? [...(charter.acceptanceSignals ?? []), ...(charter.scope?.included ?? [])]
      : []),
  ]
  const text = lines.join(' ')
  const variants =
    charter.obligations?.filter(o => o.requirementId === id).flatMap(o => (o.searchCase ? [o.searchCase] : [])) ?? []
  if (!search.test(text) && !variants.length) return
  const noMatch = lines.some(line => empty.test(line))
  const match =
    lines.some(line => !empty.test(line) && positive.test(line)) ||
    (!noMatch && (interaction.test(text) || !display.test(text)))
  return {
    match: variants.length ? variants.some(key => exampleKind(key) === 'match') : match,
    empty: variants.length ? variants.some(key => exampleKind(key) === 'empty') : noMatch,
    header: /\bheader\b/i.test(text),
    enter: /\bpress(?:es|ing)? (?:the )?enter\b/i.test(text),
    retain: /\b(?:term|query|text|value|input) (?:remains?|stays?|is retained)\b/i.test(text),
    text,
  }
}

/** A search on a named page cannot be satisfied by the same field on another page. */
export function searchPage(charter: CoverageCharter, id: string): string | null | undefined {
  const requirement = charter.requirements.find(r => r.requirementId === id)
  if (!requirement) return
  const assigned = coverageCriteria(charter).filter(c => c.requirementId === id)
  const routes = new Set(assigned.map(criterionPage).filter((route): route is string => !!route))
  // Requirements may name the page while their obligations start with "Type".
  for (const match of requirement.statement.matchAll(/\bon (\/[a-zA-Z0-9_/-]*)(?=$|[\s.,])/gi)) routes.add(match[1])
  if (routes.size > 1) return null
  return routes.values().next().value
}

// Only a complete, approved action and an exact new signal can describe a
// transition. Page labels are data for matching, never instructions to parse.
function literal(value: string) {
  const quoted = /^(?:"([^"“”]+)"|“([^"“”]+)”)$/.exec(value)
  if (quoted) return quoted[1] ?? quoted[2]
  if (!/["“”]|\b(?:and|then|or|without|after|before)\b/i.test(value)) return value
}

export function interactionIntent(criterion: Criterion) {
  if (criterion.searchCase || !criterion.requirementId) return
  const action = /^(Click|Type|Enter) (.+?)(?: in (?:the )?(header|main)(?: area)?)?\.?$/i.exec(
    pageInstruction(criterion.behavior).rest,
  )
  if (!action) return
  const kind: 'activate' | 'type' = action[1].toLowerCase() === 'click' ? 'activate' : 'type'
  const input = kind === 'type' ? /^("[^"]+"|“[^”]+”|[^"“”]+?) (?:in|into) (.+)$/i.exec(action[2]) : undefined
  const query = input ? literal(input[1]) : undefined
  const fieldName = literal(input ? input[2] : action[2])
  const dynamic =
    !!input &&
    /^the first (?:currently )?visible (?:public )?(?:[\p{L} -]{1,30} )?(?:name|title|label)$/iu.test(input[1])
  if (dynamic && (!fieldName || !/^filter\b/i.test(fieldName))) return
  const signal = /^(.+?) (?:appears|is (?:visible|shown|displayed))\.?$/i.exec(criterion.outcome)
  const expected = signal ? literal(signal[1]) : undefined
  if (
    !fieldName ||
    search.test(fieldName) ||
    !expected ||
    (kind === 'type' &&
      (!query ||
        query.length > 80 ||
        /\b(?:password|pin|passcode|otp|token|secret|credit card|email|phone|address|api key|verification code)\b/i.test(
          fieldName,
        ))) ||
    [fieldName, query].some(value => value?.toLowerCase() === expected.toLowerCase()) ||
    !/[\p{L}\p{N}]/u.test(expected) ||
    /^(?:ok|success|done|passed|works(?: as expected)?|tbd|todo|(?:a |the )?(?:new |expected |correct |matching )?(?:text|message|results?|content|page|outcome|changes?))[.!]?$/i.test(
      expected,
    )
  )
    return
  return { kind, fieldName, query, expected, dynamic, region: action[3]?.toLowerCase() }
}

function coversInteraction(charter: CoverageCharter, criteria: Criterion[], probes: DesignProbe[]) {
  const claimed = new Set<number>()
  const actions = new Set<string>()
  for (const probe of probes) {
    const [index, ...rest] = probe.criterionIndices ?? []
    const criterion = criteria.find(item => item.criterionIndex === index)
    if (
      !criterion ||
      rest.length ||
      claimed.has(index) ||
      probe.requirementIds.length !== 1 ||
      probe.requirementIds[0] !== criterion.requirementId ||
      !designProbeSchema.safeParse(probe).success ||
      probe.pressEnter ||
      probe.retainQuery ||
      !probe.expected
    )
      return false
    const page = criterionPage(criterion)
    if (page && page !== probe.route) return false
    claimed.add(index)
    const intent = interactionIntent(criterion)
    if (!intent) {
      if (probe.kind !== 'inspect' || !passiveCriterion(criterion, probe.expected)) return false
      const needs = searchNeeds(charter, probe.requirementIds[0])
      if (
        needs &&
        (probe.targetRole !== 'searchbox' ||
          !matchesSearchField(needs.text, probe.expected) ||
          excludedSearchField(charter, needs.text, probe.expected) ||
          (needs.header && probe.region !== 'header'))
      )
        return false
      continue
    }
    const key = JSON.stringify([probe.route, probe.region, probe.fieldName, probe.query])
    if (actions.has(key)) return false
    actions.add(key)
    if (
      probe.kind !== intent.kind ||
      probe.fieldName !== intent.fieldName ||
      (intent.dynamic
        ? !probe.dataRule?.first || probe.dataRule.variant !== 'MATCH' || probe.dataRule.articlesOnly
        : !!probe.dataRule || probe.query !== intent.query) ||
      probe.expected !== intent.expected ||
      !probe.region ||
      (intent.region && probe.region !== intent.region)
    )
      return false
  }
  return claimed.size === criteria.length
}

function searchOutcome(kind: DesignProbe['kind'], outcome: string, link?: string) {
  if (kind === 'fill') return {}
  if (kind === 'detail') {
    const detail = /^The detail page at (\/\S*) shows “([^“”]+)”\.$/.exec(outcome)
    return { detailRoute: detail?.[1], expected: link }
  }
  return { expected: /^“([^“”]+)”/.exec(outcome)?.[1] }
}

// Explicitly authorized search probes can verify an input without submitting,
// open a result, or submit a blank field. A generic search match cannot stand
// in for any of these operations. Match the entire approved instruction and
// outcome before crediting either the plan or its sealed browser steps.
function parseSearchInstruction(criterion: Criterion) {
  const { requirementId, behavior, outcome, criterionIndex } = criterion
  const instruction =
    /^On (\/[^, ]*), (fill|submit) the (header|main) search field “([^“”]+)” (?:blank|with “([^“”]+)”(?: and open “([^“”]+)”)?)\.$/.exec(
      behavior,
    )
  if (!instruction) return
  const [, route, operation, region, fieldName, query, link] = instruction
  if (operation === 'fill' && link) return
  const kind = operation === 'fill' ? 'fill' : link ? 'detail' : query ? 'empty' : 'blank'
  const parsed = designProbeSchema.safeParse({
    id: 'approved',
    kind,
    route,
    region,
    fieldName,
    query,
    ...searchOutcome(kind, outcome, link),
    requirementIds: [requirementId],
    criterionIndices: [criterionIndex],
  })
  return parsed.data
}

function inSearchScope(charter: CoverageCharter, probe: DesignProbe) {
  const { route, detailRoute } = probe
  return (
    charter.scope?.included.every(path => /^\/(?!\/)[a-z0-9_/-]*$/.test(path)) &&
    [route, detailRoute].every(path => !path || charter.scope?.included.includes(path))
  )
}

function explicitSearch(charter: CoverageCharter, assigned: Criterion[]) {
  if (assigned.length !== 1) return
  const [criterion] = assigned
  if (criterion.caseType || criterion.searchCase) return
  if (
    !charter.requirements.some(r => r.requirementId === criterion.requirementId && r.statement === criterion.behavior)
  )
    return
  const probe = parseSearchInstruction(criterion)
  if (probe && inSearchScope(charter, probe) && criterion.outcome === searchSteps(probe).at(-1)?.[1]) return probe
}

function matchesSearchProbe(approved: DesignProbe | undefined, linked: DesignProbe[]) {
  if (!approved || linked.length !== 1) return false
  const [probe] = linked
  return (
    designProbeSchema.safeParse(probe).success &&
    canonicalContractJson({ ...probe, id: approved.id }) === canonicalContractJson(approved)
  )
}

function explicitInstruction(c: { behavior: string } | CoverageCharter['requirements'][number]) {
  return /^On \/[^, ]*, (fill|submit) the (header|main) search field “/.test('behavior' in c ? c.behavior : c.statement)
}

function explicitRequirements(charter: CoverageCharter, criteria: Criterion[]) {
  return new Set([...charter.requirements, ...criteria].filter(explicitInstruction).map(item => item.requirementId))
}

function hasUnassignedSearch(charter: CoverageCharter, criteria: Criterion[], probes: DesignProbe[]) {
  const ids = new Set(charter.requirements.map(r => r.requirementId))
  return criteria.some(c => !c.requirementId) || probes.some(p => p.requirementIds.some(id => !ids.has(id)))
}

export function missingDesignCoverage(charter: CoverageCharter, probes: DesignProbe[]) {
  const criteria = coverageCriteria(charter)
  const explicit = explicitRequirements(charter, criteria)
  if (explicit.size && hasUnassignedSearch(charter, criteria, probes)) return true
  // Criteria on named pages are matched to their own check, like actions.
  const interactive =
    criteria.some(c => {
      const needs = c.requirementId && searchNeeds(charter, c.requirementId)
      return interactionIntent(c) || (criterionPage(c) && !(needs?.match || needs?.empty))
    }) || probes.some(p => p.kind === 'activate' || p.kind === 'type')
  const localIds = new Set<string>()
  if (interactive) {
    for (const r of charter.requirements.filter(r => !explicit.has(r.requirementId))) {
      const needs = searchNeeds(charter, r.requirementId)
      if (!needs?.match && !needs?.empty) localIds.add(r.requirementId)
    }
    const localCriteria = criteria.filter(c => c.requirementId && localIds.has(c.requirementId))
    const localProbes = probes.filter(p => p.requirementIds.some(id => localIds.has(id)))
    if (
      !localIds.size ||
      criteria.some(c => !c.requirementId) ||
      !coversInteraction(charter, localCriteria, localProbes) ||
      probes.some(
        p =>
          !localProbes.includes(p) &&
          (p.kind === 'activate' ||
            p.kind === 'type' ||
            p.criterionIndices?.some(index => localCriteria.some(c => c.criterionIndex === index))),
      )
    )
      return true
  }
  return charter.requirements.some(({ requirementId: id }) => {
    if (localIds.has(id)) return false
    const linked = probes.filter(p => p.requirementIds.includes(id))
    if (!linked.length) return true
    const assigned = criteria.filter(c => c.requirementId === id)
    if (explicit.has(id)) return !matchesSearchProbe(explicitSearch(charter, assigned), linked)
    const page = searchPage(charter, id)
    if (page === null || (page && linked.some(p => p.route !== page))) return true
    const cases = assigned.filter(c => c.searchCase)
    if (
      cases.some(
        c =>
          !linked.some(
            p =>
              p.criterionIndices?.includes(c.criterionIndex) &&
              p.kind === (exampleKind(c.searchCase!) === 'match' ? 'search' : 'empty'),
          ),
      )
    )
      return true
    const fieldName = linked.find(p => p.fieldName)?.fieldName?.toLowerCase()
    const additional = assigned.filter(
      c =>
        !!c.caseType &&
        !c.searchCase &&
        !!fieldName &&
        c.behavior.toLowerCase().includes(fieldName) &&
        /\bdifferent (?:currently )?visible\b|\breplace the (?:text|query)\b|\bthen correct it\b|\bpress Enter\b/i.test(
          c.behavior,
        ),
    )
    if (
      additional.some(
        c =>
          !linked.some(
            p =>
              p.criterionIndices?.length === 1 &&
              p.criterionIndices[0] === c.criterionIndex &&
              p.kind === (/press Enter/i.test(c.behavior) ? 'empty' : 'search') &&
              p.pressEnter === (/press Enter/i.test(c.behavior) || undefined) &&
              p.live === (!/press Enter/i.test(c.behavior) || undefined) &&
              p.dataRule?.different ===
                (/different (?:currently )?visible|replace the (?:text|query)/i.test(c.behavior) || undefined) &&
              p.dataRule?.setup ===
                (/replace the (?:text|query)/i.test(c.behavior)
                  ? 'FIRST'
                  : /then correct it/i.test(c.behavior)
                    ? 'TYPO'
                    : undefined),
          ),
      )
    )
      return true
    const needs = searchNeeds(charter, id)
    if (needs && linked.some(p => excludedSearchField(charter, needs.text, p.fieldName ?? p.expected ?? '')))
      return true
    if (!needs) return linked.some(p => p.kind !== 'inspect' || !passiveTarget(charter, id, p.expected ?? ''))
    if (!needs.match && !needs.empty)
      return linked.some(
        p =>
          p.targetRole !== 'searchbox' ||
          !matchesSearchField(needs.text, p.expected ?? '') ||
          (needs.header && p.region !== 'header'),
      )
    return (
      linked.some(
        p =>
          (needs.header && p.region !== 'header') ||
          !p.fieldName ||
          !matchesSearchField(needs.text, p.fieldName) ||
          (needs.enter && !cases.length && !p.pressEnter) ||
          (needs.retain && !p.retainQuery) ||
          (p.kind !== 'search' && p.kind !== 'empty'),
      ) ||
      (needs.match && !linked.some(p => p.kind === 'search')) ||
      (needs.empty && !linked.some(p => p.kind === 'empty'))
    )
  })
}

type Scenario = { intent: { requirementIds?: string[]; [key: string]: unknown } }
export type CoverageGap = { requirementId: string; statement: string; reason: string }

// The charter is immutable, so both the designer and the verifier can derive
// the same ordered criteria without trusting an agent-supplied requirement ID.
export function coverageCriteria(charter: CoverageCharter) {
  const criteria: {
    caseType?: string
    searchCase?: SearchCase
    requirementId?: string
    obligationId?: string
    behavior: string
    outcome: string
  }[] = []
  const signals = new Set<string>()
  for (const req of charter.requirements) {
    const obligations = charter.obligations?.filter(o => o.requirementId === req.requirementId) ?? []
    for (const obligation of obligations) {
      for (const outcome of obligation.acceptanceSignals) {
        signals.add(outcome)
        criteria.push({
          requirementId: req.requirementId,
          ...(obligation.obligationId && { obligationId: obligation.obligationId }),
          ...(obligation.caseType && { caseType: obligation.caseType }),
          ...(obligation.searchCase && { searchCase: obligation.searchCase }),
          behavior: obligation.statement,
          outcome,
        })
      }
    }
    if (!obligations.length) {
      criteria.push({ requirementId: req.requirementId, behavior: req.statement, outcome: req.statement })
      signals.add(req.statement)
    }
  }
  // Additional charter-wide outcomes must be checked, but cannot be
  // arbitrarily assigned to every requirement in a multi-feature portfolio.
  for (const outcome of new Set(charter.acceptanceSignals)) {
    if (!signals.has(outcome))
      criteria.push({
        behavior: outcome,
        outcome,
        ...(charter.requirements.length === 1 && { requirementId: charter.requirements[0].requirementId }),
      })
  }
  return criteria.map((criterion, criterionIndex) => ({ ...criterion, criterionIndex }))
}

type Criterion = ReturnType<typeof coverageCriteria>[number]
type Step = { action: string; expected: string }
function concrete(step: unknown): step is Step {
  if (!step || typeof step !== 'object') return false
  const { action, expected } = step as Step
  return (
    typeof action === 'string' &&
    !!action.trim() &&
    typeof expected === 'string' &&
    !!expected.trim() &&
    !/^(?:ok|success|passed|works as expected|as expected|click performed|tbd|todo)[.!]?$/i.test(expected.trim())
  )
}

function verifyChecks(charter: CoverageCharter, scenarios: Scenario[]) {
  const criteria = coverageCriteria(charter)
  const verified = new Set<number>()
  const invalid = new Set<string>()
  const ownerBySteps = new Map<string, string>()
  for (const { intent } of scenarios) {
    let independentCase: string | undefined
    const linked = intent.requirementIds ?? []
    const steps = Array.isArray(intent.steps) ? intent.steps : []
    const checked = new Set<string>()
    const seen = new Set<number>()
    for (const entry of Array.isArray(intent.coverageChecks) ? intent.coverageChecks : []) {
      const parsed = coverageCheckSchema.safeParse(entry)
      if (!parsed.success) {
        linked.forEach(id => invalid.add(id))
        continue
      }
      const { criterionIndex, actionStepIndex, assertionStepIndex, wouldFailIf } = parsed.data
      const criterion = criteria[criterionIndex]
      const action = steps[actionStepIndex]
      const assertion = steps[assertionStepIndex]
      if (
        !criterion ||
        seen.has(criterionIndex) ||
        !linked.length ||
        (criterion.requirementId && !linked.includes(criterion.requirementId)) ||
        actionStepIndex > assertionStepIndex ||
        !concrete(action) ||
        !concrete(assertion) ||
        !opensNamedPage(criterion, steps[0]) ||
        !directCheck(criterion, action, assertion, wouldFailIf)
      ) {
        linked.forEach(id => invalid.add(id))
        continue
      }
      if ((criterion.caseType || criterion.searchCase) && criterion.obligationId) {
        const key = JSON.stringify(steps.map(s => [s?.action, s?.expected]))
        const prior = ownerBySteps.get(key)
        if (
          (prior && prior !== criterion.obligationId) ||
          (independentCase && independentCase !== criterion.obligationId)
        ) {
          linked.forEach(id => invalid.add(id))
          continue
        }
        independentCase = criterion.obligationId
        ownerBySteps.set(key, criterion.obligationId)
      }
      seen.add(criterionIndex)
      verified.add(criterionIndex)
      if (criterion.requirementId) checked.add(criterion.requirementId)
    }
    // An extra scenario cannot inherit credit from another scenario that did
    // exercise the same requirement.
    for (const id of linked) if (!checked.has(id)) invalid.add(id)
  }
  return { missing: criteria.filter(c => !verified.has(c.criterionIndex)), invalid }
}

function opensNamedPage(criterion: Criterion, first: unknown) {
  const page = criterionPage(criterion)
  return !page || (concrete(first) && first.action === visitorStep(page)[0])
}

function directCheck(criterion: Criterion, action: Step, assertion: Step, wouldFailIf: string) {
  if ([action.action, assertion.expected, criterion.outcome].includes(wouldFailIf)) return false
  const intent = interactionIntent(criterion)
  if (intent) {
    const label =
      intent.kind === 'activate'
        ? `Click “${intent.fieldName}”`
        : `Type ${intent.dynamic ? filterRecord : '“' + intent.query + '”'} in “${intent.fieldName}”`
    return action === assertion && action.action === label && assertion.expected === `“${intent.expected}” is visible.`
  }
  if ([action, assertion].some(step => /^(?:Click “[^”]+”|Type “[^”]+” in “[^”]+”)$/.test(step.action))) return false
  const binding = approvedBinding({ ...assertion, stepId: '' })
  if (binding && binding.kind !== 'ASSERTION') return false
  if (
    binding?.kind === 'ASSERTION' &&
    binding.operation.includes('.url.') &&
    !/\b(?:route|url|path|address|redirect|destination)\b|\//i.test(criterion.outcome)
  )
    return false
  // A navigation receipt proves arrival only. A named visibility check
  // cannot stand in for a different outcome in a compound requirement.
  if (/^Open .+ as a visitor$/.test(assertion.action)) return false
  const visible = /^Find (?:the )?“([^”]+)” (?:field|on the page)$/.exec(assertion.action)
  if (visible) {
    const name = words(visible[1]).join(' ')
    return (
      !!name &&
      (' ' + words(criterion.behavior + ' ' + criterion.outcome).join(' ') + ' ').includes(' ' + name + ' ') &&
      display.test(criterion.outcome)
    )
  }
  return true
}

function matchesSearchCheck(probe: DesignProbe, coverageChecks: unknown, stepCount: number) {
  if (!Array.isArray(coverageChecks) || coverageChecks.length !== 1) return false
  const check = coverageCheckSchema.safeParse(coverageChecks[0])
  return (
    check.success &&
    check.data.criterionIndex === probe.criterionIndices?.[0] &&
    check.data.actionStepIndex === 1 &&
    check.data.assertionStepIndex === stepCount - 1
  )
}

function matchesSearchSteps(probe: DesignProbe | undefined, linked: Scenario[]) {
  if (!probe || linked.length !== 1) return false
  const intent = linked[0].intent
  const expected = [visitorStep(probe.route), ...searchSteps(probe)]
  const { steps, coverageChecks, requirementIds } = intent
  return (
    requirementIds?.length === 1 &&
    Array.isArray(steps) &&
    matchesSearchCheck(probe, coverageChecks, expected.length) &&
    steps.length === expected.length &&
    expected.every(([action, result], i) => action === steps[i]?.action && result === steps[i]?.expected)
  )
}

function reviewIssue(review: ReturnType<typeof verifyChecks>, requirementId: string) {
  const unchecked = review.missing.filter(c => !c.requirementId || c.requirementId === requirementId)
  return unchecked.length
    ? 'Missing a direct check for “' +
        unchecked[0].outcome +
        '”' +
        (unchecked.length > 1 ? ' and ' + (unchecked.length - 1) + ' more approved outcomes.' : '.')
    : review.invalid.has(requirementId)
      ? 'A linked scenario does not show which action and assertion verify this requirement.'
      : undefined
}

// Inspect the executable intent sealed by designPlan. Titles, free-form
// narratives and requirement IDs alone never establish a search outcome.
export function coverageGaps(input: { analysis: { content: CoverageCharter }; scenarios: Scenario[] }): CoverageGap[] {
  const charter = input.analysis.content
  const gaps: CoverageGap[] = []
  const review = verifyChecks(charter, input.scenarios)
  const criteria = coverageCriteria(charter)
  const explicit = explicitRequirements(charter, criteria)
  for (const { requirementId, statement } of charter.requirements) {
    const needs = searchNeeds(charter, requirementId)
    const linked = input.scenarios.filter(s => s.intent.requirementIds?.includes(requirementId))
    const reason = reviewIssue(review, requirementId)
    if (explicit.has(requirementId)) {
      const assigned = criteria.filter(c => c.requirementId === requirementId)
      if (reason || !matchesSearchSteps(explicitSearch(charter, assigned), linked))
        gaps.push({
          requirementId,
          statement,
          reason: reason ?? 'Missing the exact approved search action and result.',
        })
      continue
    }
    let match = false,
      noMatch = false,
      unrelated = false,
      field = false
    for (const { intent } of linked) {
      const steps = Array.isArray(intent.steps) ? intent.steps : []
      let typed = false,
        selected = false
      for (const step of steps) {
        const action = String(step?.action ?? '')
        const target = /^Find (?:the )?“([^”]+)”/.exec(action)?.[1]
        if (
          target &&
          (needs ? excludedSearchField(charter, needs.text, target) : !passiveTarget(charter, requirementId, target))
        )
          unrelated = true
        if (!needs) continue
        if (/^Find the “.+” field$/.test(action) && search.test(action)) field = true
        const fill = /^Focus the (header|page) search field and type (.+)$/.exec(action)
        if (fill) {
          selected = dynamicSearchPhrases.has(fill[2])
          typed = (selected || /^“.+”$/.test(fill[2])) && (!needs.header || fill[1] === 'header')
        }
        if (!typed || !/^(?:Submit the search( with Enter)?|Observe the live search results)$/.test(action)) continue
        if (
          needs.enter &&
          !action.endsWith('with Enter') &&
          !criteria.some(c => c.requirementId === requirementId && c.searchCase)
        )
          continue
        const expected = String(step.expected ?? '')
        if (
          selected &&
          /^The selected public record appears in the results( and the query remains visible)?\.$/.test(expected) &&
          (!needs.retain || expected.includes('query remains visible'))
        ) {
          match = true
          continue
        }
        const signal = /^“([^”]+)” is visible/.exec(expected)?.[1]
        if (!signal || (needs.retain && !expected.includes('query remains visible'))) continue
        if (expected.includes('no unrelated results appear')) noMatch = true
        else if (!empty.test(signal)) match = true
      }
    }
    const missing = []
    if (needs?.match && !match) missing.push('a matching search')
    if (needs?.empty && !noMatch) missing.push('a search with no matches')
    if (needs && !needs.match && !needs.empty && !field) missing.push('the search field')
    if (missing.length || unrelated || reason)
      gaps.push({
        requirementId,
        statement,
        reason: missing.length
          ? 'No verified check for ' + missing.join(' or ') + '.'
          : (reason ?? 'The recorded visibility check does not exercise the approved behavior.'),
      })
  }
  return gaps
}
