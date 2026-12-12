import { expect, it } from 'vitest'

import {
  draftReferenceKey,
  emptyThread,
  exactScenarioReference,
  parseScenarioThread,
  saveReviewQueue,
  scenarioThreadKey,
  selectedReference,
  type ScenarioReference,
} from './scenario-thread'

const source: ScenarioReference = {
  file: 1,
  hunk: 2,
  path: 'appraise-playwright/scenarios/001.cjs',
  anchor: { side: 'new', line: 18 },
}
const adjacent = { ...source, anchor: { ...source.anchor, line: 19 } }

it('keeps exact range keys distinct and rejects gaps, mixed sides or incomplete scope', () => {
  const range = selectedReference([source, adjacent])!
  expect(exactScenarioReference(range, [source, adjacent])).toBe(true)
  expect(exactScenarioReference(range, [source])).toBe(false)
  expect(exactScenarioReference({ ...range, path: '../different.ts' }, [source, adjacent])).toBe(false)
  expect(selectedReference([source, { ...adjacent, hunk: 3 }])).toBeUndefined()
  expect(selectedReference([source, { ...adjacent, anchor: { ...adjacent.anchor, side: 'old' } }])).toBeUndefined()
  expect(draftReferenceKey(range)).not.toBe(draftReferenceKey(source))
})

it('binds drafts to project, scenario, diff view and revision', () => {
  const first = { projectId: 'a', view: 'staged', scenarioId: 'receipt', revision: 'rev-1' }
  const options = [{ projectId: 'b' }, { view: 'working' }, { scenarioId: 'other' }, { revision: 'rev-2' }]
  for (const change of options) expect(scenarioThreadKey(first)).not.toBe(scenarioThreadKey({ ...first, ...change }))
})

it('saves an ordered, exact batch once and refuses edited previews', () => {
  const note = { id: 'b3c9e20d-0151-4c3d-8b68-15cb3c47c32f', text: 'Clarify this check.', source }
  const second = { id: '7cd6901a-b692-4e8a-80d8-20e6e144be97', text: 'Add a scenario note.' }
  const state = parseScenarioThread(JSON.stringify({ ...emptyThread, queue: [note, second] }))
  expect(saveReviewQueue(state, [second, note])).toBeNull()
  const saved = saveReviewQueue(state, state.queue)!
  expect(saved.saved.map(item => item.text)).toEqual([note.text, second.text])
  expect(saveReviewQueue(saved, state.queue)).toBeNull()
  expect(() =>
    parseScenarioThread(JSON.stringify({ ...emptyThread, queue: [{ ...note, text: 'secret=fixture_secret_value' }] })),
  ).toThrow()
})
