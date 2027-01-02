import {
  designProbeSchema,
  type PublicExample,
  designerCommandSchema,
  type DesignProbe,
  type DesignerCommand,
  type DesignerView,
} from '@/lib/quality-journey/designer'
import {
  coverageCriteria,
  criterionPage,
  excludedSearchField,
  interactionIntent,
  pageText,
  matchesSearchField,
  passiveCriterion,
  searchNeeds,
  searchPage,
  missingDesignCoverage,
  type CoverageCharter,
} from '@/lib/quality-journey/requirement-coverage'
import { sensitivePage } from './analysis-browser-grant'
import type { currentBrowserPreview } from './analysis-browser-grant'

import { exampleKind, searchTerm } from '@/lib/quality-journey/behavior-cases'
type Preview = Awaited<ReturnType<typeof currentBrowserPreview>>
type Page = NonNullable<Preview>['pages'][number]
type Criteria = ReturnType<typeof coverageCriteria>
type Control = NonNullable<DesignerView['preview']>[number]['controls'][number]

function relevance(label: string, control: Control) {
  const text = label.toLowerCase()
  const name = control.name.toLowerCase()
  const search = /\b(search\w*|find|quer(?:y|ies)|results?)\b/i.test(text)
  const field = control.role === 'searchbox'
  const words = name.match(/[\p{L}\p{N}]{3,}/gu) ?? []
  const tokens = new Set(text.match(/[\p{L}\p{N}]+/gu))
  const matches = words.filter(
    word =>
      !['the', 'and', 'for', 'app', 'page', 'button', 'link', 'header', 'main'].includes(word) && tokens.has(word),
  ).length
  if (!matches && !(field && search)) return 0
  return (
    matches +
    (text.includes(name) ? 5 : 0) +
    (field && search ? 10 : 0) +
    (text.includes(control.role) ? 3 : 0) +
    (text.includes(control.region) ? 3 : 0)
  )
}

function publicSource(preview: NonNullable<Preview>, page: NonNullable<Preview>['pages'][number], label: string) {
  return (
    !page.access &&
    !preview.sensitiveStart &&
    !sensitivePage(preview.origin, page.path) &&
    !/\b(?:users?|members?|profiles?|customers?|accounts?|contacts?|patients?|people|employees?)\b/i.test(label)
  )
}

// An action must name exactly one actual control. A public example can
// support an observation, but cannot supply a target or authorize input.
function interactiveChecks(preview: NonNullable<Preview>, page: Page, criteria: Criteria) {
  const probes: DesignProbe[] = []
  for (const criterion of criteria) {
    const intent = interactionIntent(criterion)
    const quoted = /^["“]([^"“”]+)["”] /.exec(criterion.outcome)?.[1]
    const exact = !intent && page.controls.some(c => c.name === quoted)
    const candidates = page.controls.filter(c => {
      if (!intent) return (!exact || c.name === quoted) && passiveCriterion(criterion, c.name)
      if (intent.fieldName !== c.name || (intent.region && intent.region !== c.region)) return false
      return intent.kind === 'activate' ? c.role === 'button' || c.role === 'link' : c.role === 'textbox'
    })
    // Exploration keeps only control names and words from the brief. Like the result of a click, other approved text
    // is looked for in the browser when the check is designed.
    const text = candidates.length ? undefined : pageText(criterion)
    const control = text ? { name: text, role: undefined, region: undefined, enabled: true } : candidates[0]
    if (candidates.length > 1 || !control?.enabled) return
    if (
      intent &&
      (page.controls.some(c => c.name === intent.expected) ||
        page.examples?.some(example => example.title === intent.expected))
    )
      return
    const example = intent?.dynamic ? page.examples?.[0] : undefined
    if (intent?.dynamic && (!example || example.role === 'option' || !publicSource(preview, page, intent.fieldName)))
      return
    const parsed = designProbeSchema.safeParse({
      id: 'check_' + criterion.criterionIndex,
      criterionIndices: [criterion.criterionIndex],
      requirementIds: [criterion.requirementId],
      route: page.path,
      region: control.region,
      targetRole: control.role,
      kind: intent?.kind ?? 'inspect',
      expected: intent?.expected ?? control.name,
      ...(criterionPage(criterion) && { namedPage: true }),
      ...(intent && { fieldName: intent.fieldName }),
      ...(intent?.query && { query: example?.title ?? intent.query }),
      ...(example && {
        dataRule: { source: 'public', role: example.role, articlesOnly: false, first: true, variant: 'MATCH' },
      }),
    })
    if (!parsed.success) return
    probes.push(parsed.data)
  }
  return probes
}

// A criterion that names its page is checked there. The others share one page.
function pageChecks(preview: NonNullable<Preview>, routes: string[], criteria: Criteria, shared?: Page) {
  const usable = preview.pages.filter(
    page => page.observed && routes.includes(page.path) && /^[a-z0-9_/-]+$/.test(page.path),
  )
  const probes: DesignProbe[] = []
  for (const path of new Set(criteria.flatMap(c => criterionPage(c) ?? []))) {
    const page = usable.find(p => p.path === path)
    const checks =
      page &&
      interactiveChecks(
        preview,
        page,
        criteria.filter(c => criterionPage(c) === path),
      )
    if (!checks) return
    probes.push(...checks)
  }
  const rest = criteria.filter(c => !criterionPage(c))
  if (!rest.length) return probes
  for (const page of shared ? [shared] : usable) {
    const checks = interactiveChecks(preview, page, rest)
    if (checks) return [...probes, ...checks]
  }
}

export function automaticChecks(
  preview: Preview,
  routes: string[],
  environments: DesignerView['environments'],
  requirements: DesignerView['requirements'],
  charter: CoverageCharter = { requirements: requirements.map(r => ({ requirementId: r.id, statement: r.label })) },
): Extract<DesignerCommand, { type: 'authorize' }> | undefined {
  if (
    !preview?.recheck ||
    !requirements.length ||
    requirements.length > 128 ||
    !environments.some(e => e.id === preview.environmentId && e.origin === preview.origin)
  )
    return
  const criteria = coverageCriteria(charter)
  const interactive = criteria.some(c => interactionIntent(c) || criterionPage(c))
  if (interactive && criteria.length > 16) return
  const cases = requirements.flatMap(req => {
    const typed = charter.obligations?.filter(o => o.requirementId === req.id && o.caseType) ?? []
    return typed.length ? typed.map(o => ({ ...req, label: [o.statement, ...o.acceptanceSignals].join(' ') })) : [req]
  })
  let best: { score: number; probes: DesignProbe[] } | undefined
  if (interactive) {
    const probes = pageChecks(preview, routes, criteria)
    if (probes) best = { score: 0, probes }
  }
  for (const page of interactive ? [] : preview.pages) {
    if (!page.observed || !routes.includes(page.path) || !/^[a-z0-9_/-]+$/.test(page.path)) continue
    const observed = [...page.controls]
    for (const example of page.access ? [] : (page.examples ?? [])) {
      if (!['heading', 'link'].includes(example.role) || observed.some(c => c.name === example.title)) continue
      observed.push({ name: example.title, role: example.role, region: 'main', enabled: true })
    }
    const controls = observed.filter(
      c =>
        c.enabled &&
        c.name &&
        observed.filter(other => other.role === c.role && other.name === c.name && other.region === c.region).length ===
          1,
    )
    const grouped = new Map<Control, DesignProbe>()
    let score = 0
    for (const req of cases) {
      const needs = searchNeeds(charter, req.id)
      if (needs?.match || needs?.empty) return
      const candidates = controls
        .filter(
          c =>
            !needs ||
            (c.role === 'searchbox' &&
              !excludedSearchField(charter, needs.text, c.name) &&
              (!needs.header || c.region === 'header')),
        )
        .map(control => ({ control, score: relevance(req.label, control) }))
        .filter(c => c.score > 0)
        .sort((a, b) => b.score - a.score)
      const match = candidates.find(
        ({ control }) =>
          designProbeSchema.safeParse({
            id: 'inspect',
            kind: 'inspect',
            route: page.path,
            expected: control.name,
            targetRole: control.role,
            region: control.region,
            requirementIds: [req.id],
          }).success,
      )
      if (!match || candidates.filter(c => c.score === match.score).length > 1) break
      score += match.score
      const c = match.control
      const existing = grouped.get(c)
      if (existing) {
        if (!existing.requirementIds.includes(req.id)) existing.requirementIds.push(req.id)
      } else
        grouped.set(
          c,
          designProbeSchema.parse({
            id: 'inspect_' + (grouped.size + 1),
            kind: 'inspect',
            route: page.path,
            expected: c.name,
            targetRole: c.role,
            region: c.region,
            requirementIds: [req.id],
          }),
        )
    }
    const probes = Array.from(grouped.values())
    if (probes.length > 16 || probes.flatMap(p => p.requirementIds).length !== cases.length) continue
    if (!best || score > best.score) best = { score, probes }
  }
  if (best && !missingDesignCoverage(charter, best.probes))
    return {
      type: 'authorize',
      environmentId: preview.environmentId,
      loadResources: true,
      useStartGrant: true,
      allowSearch: false,
      probes: best.probes,
    }
}

// A page reset keeps a search live when the approved action is still only typing.
function liveSearchTyping(behavior: string) {
  return /^(?:From the original page,\s*)?Type /i.test(behavior) && !/press Enter/i.test(behavior)
}

// A specific example must be confirmed in the public-data form. Never send
// text extracted from an instruction as an automatically generated query.
function fixedNoMatchInput(behavior: string, field: string) {
  const input = /^(?:From the original page,\s*)?(?:type|enter) (.+?) (?:in|into) [“"]([^"“”]+)["”]/i.exec(behavior)
  if (!input || input[2] !== field) return
  const value = input[1].trim()
  const quoted = /^["“]([^"“”]+)["”]$/.exec(value)
  if (quoted) return quoted[1]
  if (
    /^(?:a|an|any) (?:non-?existent|non-?matching|absent|missing|unlisted) (?:product|item|post|record)(?: name| title)?$/i.test(
      value,
    )
  )
    return
  if (/["“”]|\b(?:term|query|word|text|phrase|string|value|input|characters?)\b/i.test(value)) return
  return value
}

// A quoted control label isn't a query. A named title can only select an
// existing public example, never introduce a new input from agent prose.
function approvedSearchData(
  criteria: ReturnType<typeof coverageCriteria>,
  field: string,
  examples: PublicExample[],
  variants: boolean,
) {
  const matches = criteria.filter(c => (variants ? c.searchCase === 'MATCH' : !c.searchCase))
  const instructions = matches.map(c => c.behavior).join(' ')
  const quoted = /"[^"“”]+"|“[^"“”]+”/g
  const values = (text: string) => (text.match(quoted) ?? []).map(s => s.slice(1, -1)).filter(s => s !== field)
  const names = new Set(values(instructions))
  // An explicit live timing instruction does not constrain which record to use.
  const unquoted = matches
    .map(c => {
      const action = c.behavior.replace(quoted, ' ')
      return c.searchCase && liveSearchTyping(c.behavior)
        ? action.replace(/\s+without pressing (?:the )?Enter[.]?$/i, '')
        : action
    })
    .join(' ')
  for (const { outcome } of matches) {
    const result = /^["“]([^"“”]+)["”] (?:appears|is shown|is displayed|is visible)\b/i.exec(outcome)
    if (result && result[1] !== field) names.add(result[1])
  }
  const title = names.size === 1 ? examples.find(e => e.role !== 'option' && names.has(e.title))?.title : undefined
  const noMatch = criteria.find(c => c.searchCase === 'NO_MATCH')?.behavior ?? ''
  const terms = values(noMatch)
  const fixedInput = fixedNoMatchInput(noMatch, field)
  const doubled =
    title && terms.length === 1 && terms[0] === title && /\btwice without (?:a )?separator\b/i.test(noMatch)
  const emptyQuery = doubled ? title + title : undefined
  const repeatLong =
    doubled &&
    criteria.some(
      c =>
        c.searchCase === 'LONG_TERM' &&
        values(c.behavior).includes(title) &&
        /without separators?.*first 80 characters/i.test(c.behavior),
    )
  const unresolved =
    (names.size > 0 && !title) ||
    !!fixedInput ||
    (terms.length > 0 && !doubled) ||
    /["“”]|\b(?:never|not|avoid|without)\b/i.test(unquoted) ||
    (!title && /\b(?:exactly|literal|fixed|specific)\b/i.test(unquoted))
  return { title, unresolved, emptyQuery, fixedInput, repeatLong, first: /\bfirst\b/i.test(unquoted), instructions }
}

// Keep the approved page separate from the action used for timing and literal input selection.
function searchActions(criteria: Criteria, route: string) {
  const actions: Criteria = []
  for (const criterion of criteria) {
    const prefix =
      /^On (\/[a-zA-Z0-9_/-]*)(?: as a signed-out visitor)?,\s+(?=(?:type|enter|search|fill|submit)\b)/i.exec(
        criterion.behavior,
      )
    if (prefix && prefix[1] !== route) return
    actions.push(prefix ? { ...criterion, behavior: criterion.behavior.slice(prefix[0].length) } : criterion)
  }
  return actions
}

// Recompute the field, route, environment and requirement links from the approved server-side snapshot.
export function searchDesign(
  preview: Preview,
  routes: string[],
  environments: DesignerView['environments'],
  charter: CoverageCharter,
) {
  if (
    !preview?.recheck ||
    !environments.some(e => e.id === preview.environmentId && e.origin === preview.origin) ||
    !charter.requirements.length
  )
    return
  const requirements = charter.requirements
    .map(r => ({
      id: r.requirementId,
      needs: searchNeeds(charter, r.requirementId),
    }))
    .filter(r => r.needs?.match || r.needs?.empty)
  if (!requirements.length) return
  const allCriteria = coverageCriteria(charter)
  const assignedCriteria = allCriteria.filter(c => requirements.some(r => r.id === c.requirementId))
  const namedRoutes = requirements.map(r => searchPage(charter, r.id))
  if (namedRoutes.some(route => route === null)) return
  const approvedRoutes = new Set(namedRoutes.filter((route): route is string => !!route))
  if (approvedRoutes.size > 1) return
  const approvedRoute = approvedRoutes.values().next().value
  const allFields = preview.pages.flatMap(page =>
    page.observed && routes.includes(page.path) && (!approvedRoute || page.path === approvedRoute)
      ? page.controls
          .filter(
            c =>
              c.enabled &&
              c.role === 'searchbox' &&
              c.name &&
              !requirements.some(r => r.needs && excludedSearchField(charter, r.needs.text, c.name)) &&
              requirements.every(r => !r.needs?.header || c.region === 'header') &&
              page.controls.filter(other => other.region === c.region && other.role === 'searchbox').length === 1 &&
              requirements.every(r => r.needs && matchesSearchField(r.needs.text, c.name)) &&
              designProbeSchema.safeParse({
                id: 'field',
                route: page.path,
                region: c.region,
                kind: 'inspect',
                expected: c.name,
                requirementIds: requirements.map(r => r.id),
              }).success,
          )
          .map(c => ({ route: page.path, field: c }))
      : [],
  )
  // Pages opened only for other criteria can repeat a header search. Search the page these criteria share.
  const others = new Set(allCriteria.filter(c => !assignedCriteria.includes(c)).map(criterionPage))
  const unnamed = allFields.filter(f => !others.has(f.route))
  const fields = unnamed.length ? unnamed : allFields
  const starting = fields.filter(f => f.route === preview.pages[0].path)
  const sharedHeader =
    starting.length === 1 &&
    starting[0].field.region === 'header' &&
    fields.every(f => f.field.region === 'header' && f.field.name === starting[0].field.name)
  const candidates =
    !approvedRoute &&
    (sharedHeader ||
      (starting.length && requirements.every(r => /\b(starting|start|home) page\b/i.test(r.needs!.text))))
      ? starting
      : fields
  if (candidates.length !== 1) return
  const [{ route, field }] = candidates
  const actions = searchActions(assignedCriteria, route)
  if (!actions) return
  const criteria = actions
  const other = allCriteria.filter(c => !assignedCriteria.includes(c))
  if (other.length && !other.some(c => interactionIntent(c) || criterionPage(c))) return
  const variants = charter.obligations?.flatMap(o => (o.searchCase ? [o.searchCase] : [])) ?? []
  if (variants.length > 16 || new Set(variants).size !== variants.length) return
  const request = {
    ...(variants.length && { variants }),
    page: preview.origin + route,
    label: field.name,
    match: requirements.some(r => r.needs?.match),
    empty: requirements.some(r => r.needs?.empty),
  }
  const page = preview.pages.find(p => p.path === route)!
  const interactions = pageChecks(preview, routes, other, page)
  if (!interactions) return
  const data = approvedSearchData(criteria, field.name, page.examples ?? [], !!variants.length)
  const articlesOnly = /\b(?:posts?|articles?)\b/i.test(field.name + ' ' + data.instructions)
  const bodyCriteria = criteria.filter(
    c =>
      !c.searchCase &&
      /\b(?:word|term)\b/i.test(c.behavior) &&
      /\b(?:first |visible |available )+(?:[\p{L}]+)(?:['’]s)? (?:body|content|contents)\b/iu.test(c.behavior),
  )
  const messageFor = (index: number) => {
    const criterion = criteria.find(c => c.criterionIndex === index)
    if (!criterion) return
    const outcome = liveSearchTyping(criterion.behavior)
      ? criterion.outcome.replace(/ while typing(?: the generated term)?(?:, before Enter is pressed)?\.?$/i, '')
      : criterion.outcome
    // An explicit no-match condition may follow the quoted message.
    const signal = outcome.replace(
      /(?: immediately)? when (?:the )?(?:typed )?(?:term|query|search) (?:matches|finds|returns) no [\p{L} -]+\.?$/iu,
      '',
    )
    const exact = /["“]([^"“”]+)["”] (?:appears|is shown|is displayed|is visible)\.?$/i.exec(signal)
    return exact && designerCommandSchema.safeParse({ type: 'discoverExamples', emptyMessage: exact[1] }).success
      ? exact[1]
      : undefined
  }
  const emptyCriteria = criteria.filter(
    c =>
      (c.searchCase && exampleKind(c.searchCase) === 'empty') ||
      (!c.searchCase &&
        (!variants.length || (/\bnonmatching term\b/i.test(c.behavior) && /press Enter/i.test(c.behavior)))),
  )
  const knownMessages = emptyCriteria.map(c => messageFor(c.criterionIndex)).filter((x): x is string => !!x)
  const emptyMessage = knownMessages.length === emptyCriteria.length ? knownMessages[0] : undefined
  const unknown = emptyCriteria.filter(c => !messageFor(c.criterionIndex))
  const liveUnknown = unknown.filter(c => c.searchCase && liveSearchTyping(c.behavior))
  const mixedUnknown = liveUnknown.length > 0 && liveUnknown.length < unknown.length
  const needsEmptyMessage = request.empty && unknown.length > 0
  const extras = criteria.filter(
    c =>
      !c.searchCase &&
      !!c.caseType &&
      c.behavior.toLowerCase().includes(field.name.toLowerCase()) &&
      /\bdifferent (?:currently )?visible\b|\breplace the (?:text|query)\b|\bthen correct it\b|\bpress Enter\b/i.test(
        c.behavior,
      ),
  )
  const publicPage = publicSource(preview, page, field.name)
  const tooLong =
    data.emptyQuery &&
    (data.emptyQuery.length > 80 ||
      (variants.includes('PUNCTUATION') && data.emptyQuery.length > 78) ||
      (variants.includes('LONG_TERM') && data.repeatLong && data.emptyQuery.length === 80))
  const source =
    (request.match || request.empty) && publicPage && !data.unresolved && !tooLong
      ? {
          route,
          environmentId: preview.environmentId,
          origin: preview.origin,
          body: !!bodyCriteria.length,
          articlesOnly,
          first: data.first,
          needsAbsent: !!request.empty && !data.emptyQuery,
          needsMessage: request.empty && needsEmptyMessage,
        }
      : undefined
  function authorize(
    answer: Extract<DesignerCommand, { type: 'searchExamples' }>,
    bodyWord?: string,
    examplesForExtra?: PublicExample[],
    discovered = false,
    submittedMessage?: string,
  ): Extract<DesignerCommand, { type: 'authorize' }> | undefined {
    if (request.match !== !!answer.match || request.empty !== !!answer.empty) return
    if (data.fixedInput && answer.empty?.query !== data.fixedInput) return
    if (
      answer.match &&
      answer.empty &&
      (answer.match.query.toLowerCase() === answer.empty.query.toLowerCase() ||
        answer.match.expected.toLowerCase() === answer.empty.expected.toLowerCase())
    )
      return
    const probes: DesignProbe[] = []
    const choices = variants.length
      ? variants.map(variant => ({ variant, key: exampleKind(variant) }))
      : (['match', 'empty'] as const).map(key => ({ key, variant: undefined }))
    for (const { key, variant } of choices) {
      const example = answer[key]
      if (!example) continue
      const assigned = criteria.filter(c => variant && c.searchCase === variant)
      const linked = requirements.filter(r => (variant ? assigned.some(c => c.requirementId === r.id) : r.needs?.[key]))
      const query =
        variant === 'LONG_TERM' && data.repeatLong && example.query === data.emptyQuery
          ? Array.from(example.query.repeat(80)).slice(0, 80).join('')
          : variant
            ? searchTerm(variant, example.query)
            : example.query
      if (
        !query ||
        query.length > 80 ||
        probes.some(p => p.query === query) ||
        (variant && !['MATCH', 'NO_MATCH'].includes(variant) && query === example.query)
      )
        return
      if (example.expected === field.name) return
      const probe = designProbeSchema.safeParse({
        id: 'search_' + (variant?.toLowerCase() ?? key),
        ...(assigned.length && { criterionIndices: assigned.map(c => c.criterionIndex) }),
        kind: key === 'match' ? 'search' : 'empty',
        route,
        fieldName: field.name,
        region: field.region,
        ...example,
        ...(key === 'empty' &&
          assigned.length && {
            expected:
              messageFor(assigned[0].criterionIndex) ??
              (assigned.some(c => /press Enter/i.test(c.behavior)) ? submittedMessage : undefined) ??
              example.expected,
          }),
        ...(variant && assigned.some(c => liveSearchTyping(c.behavior)) && { live: true }),
        query,
        requirementIds: linked.map(r => r.id),
        ...((variant ? assigned.some(c => /press Enter/i.test(c.behavior)) : linked.some(r => r.needs?.enter)) && {
          pressEnter: true,
        }),
        ...(linked.some(r => r.needs?.retain) && { retainQuery: true }),
      })
      if (!probe.success) return
      probes.push(probe.data)
    }
    for (const criterion of extras) {
      const behavior = criterion.behavior
      const different = /\bdifferent (?:currently )?visible\b|\breplace the (?:text|query)\b/i.test(behavior)
      const replace = /replace the (?:text|query)/i.test(behavior)
      const typo = /then correct it/i.test(behavior)
      const enter = /press Enter/i.test(behavior)
      const base = different
        ? examplesForExtra?.find(e => e.title !== answer.match?.query && e.role !== 'option')
        : undefined
      if (different && !base) return
      const title = base?.title ?? answer.match?.query
      if (!title && !enter) return
      const original = probes.find(p => p.kind === 'search')
      const negative = probes.find(p => p.kind === 'empty')
      const prior = enter ? negative : original
      if (!prior) return
      const expected = enter
        ? (messageFor(criterion.criterionIndex) ?? submittedMessage ?? answer.empty?.expected)
        : title
      if (!expected) return
      const dataRule =
        discovered && !data.title && examplesForExtra
          ? {
              source: 'public' as const,
              role: base?.role ?? examplesForExtra.find(e => e.title === answer.match?.query)?.role,
              first: source?.first ?? false,
              articlesOnly: source?.articlesOnly ?? false,
              variant: enter ? ('NO_MATCH' as const) : ('MATCH' as const),
              ...(different && { different: true as const }),
              ...(replace && { setup: 'FIRST' as const }),
              ...(typo && { setup: 'TYPO' as const }),
            }
          : undefined
      if ((replace || typo) && !dataRule) return
      const next = designProbeSchema.safeParse({
        ...prior,
        id: 'search_extra_' + criterion.criterionIndex,
        criterionIndices: [criterion.criterionIndex],
        requirementIds: [criterion.requirementId],
        kind: enter ? 'empty' : 'search',
        query: enter ? negative!.query : title,
        expected,
        live: enter ? undefined : true,
        pressEnter: enter ? true : undefined,
        ...(replace || typo ? { initialQuery: typo ? title + 'x' : answer.match?.query } : {}),
        dataRule,
      })
      if (!next.success) return
      probes.push(next.data)
    }
    if (bodyWord && answer.match && bodyCriteria.length) {
      const title = probes.find(p => p.kind === 'search')
      if (!title || probes.some(p => p.query === bodyWord)) return
      probes.push(
        designProbeSchema.parse({
          ...title,
          id: 'search_body',
          query: bodyWord,
          criterionIndices: bodyCriteria.map(c => c.criterionIndex),
          requirementIds: [...new Set(bodyCriteria.flatMap(c => (c.requirementId ? [c.requirementId] : [])))],
        }),
      )
    }
    probes.push(...interactions!)
    if (probes.length > 16 || missingDesignCoverage(charter, probes)) return
    return { type: 'authorize', environmentId: preview!.environmentId, allowSearch: true, loadResources: true, probes }
  }
  function fromContentExamples(
    examples: PublicExample[],
    message?: string,
    submittedMessage?: string,
    absent?: string,
  ) {
    if (mixedUnknown && !submittedMessage) return
    if (!source || !!message !== source.needsMessage) return
    const emptyQuery = request.empty ? (data.emptyQuery ?? absent) : undefined
    if (request.empty && !emptyQuery) return
    const candidates = data.title
      ? examples.filter(example => example.title === data.title)
      : source.first
        ? examples.slice(0, 1)
        : examples
    for (const { title, word, role } of candidates) {
      if (role === 'option' || (source.body && !word) || (word && title.toLowerCase().includes(word.toLowerCase())))
        continue
      const expected = source.needsMessage ? message : emptyMessage
      const parsed = designerCommandSchema.safeParse({
        type: 'searchExamples',
        ...(request.match && { match: { query: title, expected: title } }),
        ...(request.empty && { empty: { query: emptyQuery, expected } }),
      })
      if (!parsed.success || parsed.data.type !== 'searchExamples') continue
      const plan = authorize(parsed.data, source.body ? word : undefined, examples, true, submittedMessage)
      if (!plan) continue
      if (!data.title) {
        // Only a fresh, scoped observation can confer a dynamic binding.
        // Manual examples and specifically named fixtures remain literal.
        for (const probe of plan.probes) {
          if (probe.kind !== 'search' && (probe.kind !== 'empty' || data.emptyQuery)) continue
          const variant =
            probe.id === 'search_body'
              ? 'BODY_WORD'
              : (variants.find(v => probe.id === 'search_' + v.toLowerCase()) ??
                (probe.kind === 'search' ? 'MATCH' : 'NO_MATCH'))
          if (probe.dataRule) continue
          probe.dataRule = {
            source: 'public',
            role,
            first: source.first,
            articlesOnly: source.articlesOnly,
            variant,
            ...(probe.id.startsWith('search_extra_') &&
              probe.query !== title &&
              probe.kind === 'search' && { different: true }),
            ...(probe.initialQuery && { setup: probe.initialQuery.endsWith('x') ? 'TYPO' : 'FIRST' }),
          }
        }
      }
      return plan
    }
  }
  const known =
    publicPage && !source
      ? { title: data.title, emptyMessage, emptyQuery: tooLong ? undefined : data.emptyQuery }
      : undefined
  function emptyProbe(examples: PublicExample[], absent?: string, submitted = false) {
    if (submitted && !mixedUnknown) return
    if (!source?.needsMessage || !examples.length) return
    const query = data.emptyQuery ?? absent
    if (!query || (data.title && !examples.some(e => e.title === data.title && e.role !== 'option'))) return
    const live = liveUnknown.length > 0 && !submitted
    return {
      id: 'discover_empty',
      kind: 'empty' as const,
      route,
      fieldName: field.name,
      region: field.region === 'header' ? ('header' as const) : ('main' as const),
      query,
      ...(live ? { live: true as const } : requirements.some(r => r.needs?.enter) ? { pressEnter: true as const } : {}),
    }
  }
  return { request: { ...request, known }, authorize, source, fromContentExamples, emptyProbe, interactions }
}

// Ask only when two observed controls satisfy the same approved action
// and the requirements do not already identify which location to use.
// The answer selects a server-generated plan, never a supplied selector.
export function ambiguousTargets(
  preview: Preview,
  routes: string[],
  environments: DesignerView['environments'],
  requirements: DesignerView['requirements'],
  charter: CoverageCharter,
) {
  if (!preview?.recheck) return
  const criteria = coverageCriteria(charter)
  const named = criteria.some(criterionPage)
  for (const criterion of criteria) {
    const intent = interactionIntent(criterion)
    if (!intent || intent.region) continue
    const ownPage = criterionPage(criterion)
    const requirement = requirements.find(r => r.id === criterion.requirementId)
    if (
      !requirement ||
      /\b(header|main|body|toolbar|sidebar|footer|navigation)\b/i.test(requirement.label + ' ' + criterion.behavior)
    )
      continue
    for (const page of preview.pages) {
      if (!page.observed || page.partial || !routes.includes(page.path)) continue
      if (ownPage && ownPage !== page.path) continue
      const targets = page.controls.filter(
        c =>
          c.name === intent.fieldName &&
          (intent.kind === 'type' ? c.role === 'textbox' : ['button', 'link'].includes(c.role)),
      )
      if (targets.length !== 2 || targets.some(t => !t.enabled) || targets[0].region === targets[1].region) continue
      const plans = targets
        .map(target => {
          const controls = page.controls.filter(c => !targets.includes(c) || c === target)
          const narrowed = { ...page, controls }
          const plan = automaticChecks(
            { ...preview, pages: named ? preview.pages.map(p => (p === page ? narrowed : p)) : [narrowed] },
            routes,
            environments,
            requirements,
            charter,
          )
          if (
            !plan ||
            !plan.probes.some(
              p =>
                p.criterionIndices?.includes(criterion.criterionIndex) &&
                p.route === page.path &&
                p.region === target.region,
            )
          )
            return
          const label =
            (target.region === 'header' ? 'Header' : 'Page body') +
            ' · ' +
            (target.role === 'textbox' ? 'text field' : target.role) +
            ' “' +
            target.name +
            '”'
          return { label, plan }
        })
        .filter(t => !!t)
      if (plans.length === 2)
        return {
          name: intent.fieldName,
          route: page.path,
          action: criterion.behavior,
          expected: criterion.outcome,
          plans,
        }
    }
  }
}
