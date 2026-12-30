import { describe, expect, it, vi } from 'vitest'
import { recordAppManagedWorkerProgress } from '@/services/coordinator/app-managed-worker-progress'
import {
  createJourneyCommentaryReader,
  createJourneyUpdatesPropertyReader,
  withJourneyUpdates,
  withoutJourneyUpdates,
} from './journey-commentary'

const texts = (report: ReturnType<typeof vi.fn>) => report.mock.calls.map(([update]) => update.text)

it('keeps the proposal when a marked update runs long', () => {
  const report = vi.fn()
  const reader = createJourneyCommentaryReader(report)
  const long = 'A long update. '.repeat(60)
  expect(reader.push(`[Journey update]${long}[/Journey update]\n{"a":1}`)).toBe('{"a":1}')
  // The journal then leaves the long one out, as it does anything that people cannot read.
  const scope = { journeyId: 'j', targetProjectId: 'p', attemptId: 'long' }
  expect(recordAppManagedWorkerProgress(scope, { kind: 'COMMENTARY', text: texts(report)[0] })).toBeUndefined()
})

describe('updates inside a strict schema', () => {
  const schema = {
    type: 'object',
    properties: { toolName: { type: 'string' } },
    required: ['toolName'],
    additionalProperties: false,
  }

  it('asks for the updates first and hands on the untouched proposal', () => {
    const wrapped = withJourneyUpdates(schema)
    expect(Object.keys(wrapped.properties)).toEqual(['journeyUpdates', 'toolName'])
    expect(wrapped.required).toEqual(['journeyUpdates', 'toolName'])
    expect(withoutJourneyUpdates('{"journeyUpdates":["One."],"toolName":"x"}')).toBe('{"toolName":"x"}')
    expect(withoutJourneyUpdates('not json')).toBe('not json')
  })

  it.each([1, 3, 1000])('reports each update once, as soon as it is complete, in chunks of %i', size => {
    const report = vi.fn()
    const reader = createJourneyUpdatesPropertyReader(report)
    const reply =
      '{ "journeyUpdates": ["The brief says \\"any\\" browser.", "Path C:\\\\x, [then] this."], "toolName": "[\\"No\\"]" }'
    for (let at = 0; at < reply.length; at += size) reader.push(reply.slice(at, at + size))
    expect(texts(report)).toEqual(['The brief says "any" browser.', 'Path C:\\x, [then] this.'])
  })

  it('reports nothing from a reply that starts another way', () => {
    const report = vi.fn()
    createJourneyUpdatesPropertyReader(report).push('{"toolName":"x","journeyUpdates":["Late."]}')
    expect(report).not.toHaveBeenCalled()
  })
})
