import { describe, expect, it } from 'vitest'
import type { CDPSession } from 'playwright'
import { absentTerm, deriveTerm, visibleExamples } from './public-examples'

function session(values: unknown[]): CDPSession {
  return {
    send: async (method: string) =>
      method === 'Page.getFrameTree'
        ? { frameTree: { frame: { id: 'main' } } }
        : method === 'Page.createIsolatedWorld'
          ? { executionContextId: 1 }
          : { result: { value: values } },
  } as unknown as CDPSession
}

describe('public examples for verified Journey runs', () => {
  it('retains validated public records and rejects private or malformed samples', async () => {
    const examples = await visibleExamples(
      session([
        { role: 'heading', title: 'Maple Shelf' },
        { role: 'heading', title: 'Private messages' },
        { role: 'heading', title: 'Token 123456' },
        { role: 'heading', title: 'Wrong', href: '/private' },
        { role: 'link', title: 'Oak Desk', word: 'crafted' },
      ]),
    )
    expect(examples).toEqual([
      { role: 'heading', title: 'Maple Shelf' },
      { role: 'link', title: 'Oak Desk', word: 'crafted' },
    ])
  })

  it('derives reusable search values from the current record', () => {
    const first = { role: 'heading' as const, title: 'Maple Shelf' }
    const second = { role: 'heading' as const, title: 'Oak Desk' }
    expect(deriveTerm('MATCH', first.title)).toBe('Maple Shelf')
    expect(deriveTerm('CASE_VARIANT', first.title)).toBe('mAPLE sHELF')
    expect(deriveTerm('CASE_VARIANT', 'iOS 42 – Élan!')).toBe('Ios 42 – éLAN!')
    expect(deriveTerm('PREFIX', first.title)).toBe('Maple')
    expect(deriveTerm('FIRST_CHARACTER', first.title)).toBe('M')
    expect(deriveTerm('WORD', 'A guide to Type-safe actions')).toBe('Type-safe')
    expect(deriveTerm('WORD_PAIR', 'A guide to Type-safe actions')).toBe('Type-safe actions')
    expect(deriveTerm('WORD_SPACE', 'A guide to Type-safe actions')).toBe('Type-safe ')
    expect(deriveTerm('DEHYPHENATED', 'A guide to Type-safe actions')).toBe('A guide to Type safe actions')
    expect(deriveTerm('WORD', 'hello world!')).toBe('hello')
    expect(deriveTerm('WORD_PAIR', 'short longest!')).toBe('short longest')
    expect(deriveTerm('WORD', 'Élan cafés')).toBe('cafés')
    expect(deriveTerm('WORD_PAIR', 'Solo')).toBe('')
    const absent = absentTerm([first, second])!
    expect(absent).toMatch(/^[a-z]{16}$/)
    expect([first, second].every(example => !example.title.toLowerCase().includes(absent))).toBe(true)
    expect(absentTerm([second, first])).not.toBe(absent)
    expect(deriveTerm('PUNCTUATION', absent)).toBe(absent + '?!')
    expect(deriveTerm('LONG_TERM', absent)).toHaveLength(80)
  })
})
