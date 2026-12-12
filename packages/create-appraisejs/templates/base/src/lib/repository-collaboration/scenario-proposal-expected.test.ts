import { describe, expect, it } from 'vitest'

import { carriedScenarioValue } from './scenario-proposal-expected'
import type { ScenarioProposalTarget } from './scenario-proposal'
import type { ScenarioNote, ScenarioReference } from './scenario-thread'

const path = 'appraise-playwright/scenarios/001.cjs'
const source = { path, file: 1, hunk: 0, anchor: { line: 130, side: 'new' } } satisfies ScenarioReference
const title = {
  path,
  line: 130,
  step: 'a'.repeat(64),
  operation: 'title',
  expected: 'Receipt',
} satisfies ScenarioProposalTarget
const route = { ...title, line: 124, operation: 'route', expected: '/checkout' } satisfies ScenarioProposalTarget
const routeSource: ScenarioReference = { ...source, anchor: { line: 124, side: 'new' } }
const note = (text: string, reference: ScenarioReference | undefined = source, id = 'title'): ScenarioNote => ({
  id,
  text,
  source: reference,
})

describe('carry an explicitly named replacement from one exact note', () => {
  it('carries only the selected title note, leaving unrelated route feedback out', () => {
    const notes = [
      note('Use Payment Receipt as the page title'),
      note('Also verify the signed-out state.', routeSource, 'route'),
    ]
    expect(carriedScenarioValue(title, notes, [source, routeSource])).toEqual({
      expected: 'Payment Receipt',
      noteId: 'title',
    })
    expect(carriedScenarioValue(route, notes, [source, routeSource])).toBeUndefined()
  })

  it('carries a literal local route only to its matching route', () => {
    const notes = [note('Use "/order-receipt" as the route.', routeSource)]
    expect(carriedScenarioValue(route, notes, [routeSource])).toEqual({ expected: '/order-receipt', noteId: 'title' })
    expect(carriedScenarioValue(title, notes, [routeSource])).toBeUndefined()
  })

  it.each([
    'Use Payment Receipt or Order Receipt as the page title',
    'Use maybe Payment Receipt as the page title',
    'Use Not Payment Receipt as the page title',
    'Use Payment Receipt as the page title?',
    'Not sure which title we want',
    'Use Receipt as the page title',
    'Use Payment Receipt as the page title\nUse Final Receipt as the page title',
    'Use Payment Receipt as the route',
    'Use a better title as the page title',
    'Use Payment Receipt please as the page title',
    'Use Payment Receipt pending confirmation as the page title',
  ])('does not carry from %s', text => {
    expect(carriedScenarioValue(title, [note(text)], [source])).toBeUndefined()
  })

  it('asks for a value if another note on the same line leaves the intent uncertain', () => {
    expect(
      carriedScenarioValue(
        title,
        [note('Use Payment Receipt as the page title'), note('Maybe keep the current value?', source, 'other')],
        [source, source],
      ),
    ).toBeUndefined()
  })

  it('asks for a value if an explicit request for the same field contradicts the scoped note', () => {
    expect(
      carriedScenarioValue(
        title,
        [note('Use Payment Receipt as the page title'), { id: 'other', text: 'Use Other Receipt as the page title' }],
        [source],
      ),
    ).toBeUndefined()
  })

  it.each([
    "Don't use Payment Receipt as the page title.",
    'Keep the existing title.',
    'Please use Order Receipt as the page title.',
  ])('does not carry past possibly contrary wording elsewhere in the batch', text => {
    const primary = note('Use Payment Receipt as the page title')
    expect(carriedScenarioValue(title, [primary, { id: 'general', text }], [source])).toBeUndefined()
    expect(
      carriedScenarioValue(title, [primary, note(text, routeSource, 'wrong-line')], [source, routeSource]),
    ).toBeUndefined()
  })

  it.each([
    { ...source, path: 'appraise-playwright/scenarios/002.cjs' },
    { ...source, anchor: { line: 131, side: 'new' } },
    { ...source, anchor: { line: 130, side: 'old' } },
    { ...source, end: 131 },
  ] satisfies ScenarioReference[])('does not carry from a different or broader anchor', reference => {
    expect(
      carriedScenarioValue(title, [note('Use Payment Receipt as the page title', reference)], [reference]),
    ).toBeUndefined()
  })

  it('requires the same authorized file and hunk and an actual code reference', () => {
    const clear = note('Use Payment Receipt as the page title')
    expect(carriedScenarioValue(title, [clear], [{ ...source, file: 7 }])).toBeUndefined()
    expect(carriedScenarioValue(title, [clear], [{ ...source, hunk: 7 }])).toBeUndefined()
    expect(carriedScenarioValue(title, [clear], [])).toBeUndefined()
    expect(carriedScenarioValue(title, [{ id: 'general', text: clear.text }], [source])).toBeUndefined()
  })
})
