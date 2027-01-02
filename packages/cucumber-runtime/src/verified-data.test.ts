import { bindSearchDestination } from './verified-navigation'
import { expect, it } from 'vitest'
import { bindVerifiedStep, resolveVerifiedStep, selectPublicData, type DataRule } from './verified-data'
import type { BrowserOperationContext } from './operations/browser-handlers'

const rule: DataRule = { source: 'public', first: true, articlesOnly: false, role: 'heading', variant: 'MATCH' }
const examples = [{ role: 'heading' as const, title: 'Oak Table', word: 'handcrafted' }]
it('keeps the independent result for derived terms and honors the approved source', () => {
  for (const [variant, query] of [
    ['MATCH', 'Oak Table'],
    ['CASE_VARIANT', 'oAK tABLE'],
    ['PREFIX', 'Oak T'],
    ['FIRST_CHARACTER', 'O'],
    ['WORD', 'Table'],
    ['WORD_SPACE', 'Table '],
    ['BODY_WORD', 'handcrafted'],
  ] as const)
    expect(selectPublicData({ ...rule, variant }, examples)).toMatchObject({ query, expected: 'Oak Table' })
  expect(selectPublicData({ ...rule, variant: 'NO_MATCH' }, examples)).toBeUndefined()
  const absent = selectPublicData({ ...rule, variant: 'NO_MATCH' }, examples, 'zzunused')!
  expect(absent.expected).toBeUndefined()
  expect(selectPublicData({ ...rule, variant: 'PUNCTUATION' }, examples, 'zzunused')?.query).toBe(absent.query + '?!')
  expect(selectPublicData({ ...rule, variant: 'LONG_TERM' }, examples, 'zzunused')?.query).toHaveLength(80)
  expect(selectPublicData(rule, [])).toBeUndefined()
  expect(
    selectPublicData({ ...rule, variant: 'WORD_PAIR' }, [{ role: 'heading', title: 'Oak Table Finish' }]),
  ).toMatchObject({ query: 'Table Finish', expected: 'Oak Table Finish' })
  expect(selectPublicData({ ...rule, variant: 'WORD_PAIR' }, [{ role: 'heading', title: 'Solo' }])).toBeUndefined()
  expect(selectPublicData({ ...rule, variant: 'DEHYPHENATED' }, examples)).toBeUndefined()
  expect(
    selectPublicData({ ...rule, variant: 'DEHYPHENATED' }, [{ role: 'heading', title: 'Type-safe actions' }]),
  ).toMatchObject({ query: 'Type safe actions', expected: 'Type-safe actions' })
  expect(
    selectPublicData({ ...rule, variant: 'WORD_SPACE' }, [{ role: 'heading', title: 'A'.repeat(80) }]),
  ).toBeUndefined()
  const mixed = [{ role: 'link' as const, title: 'Unrelated' }, ...examples]
  expect(selectPublicData(rule, mixed)).toBeUndefined()
  expect(selectPublicData({ ...rule, first: false }, mixed)?.query).toBe('Oak Table')
})
it('selects the next distinct public title in the approved role', () => {
  const mixed = [
    { role: 'link' as const, title: 'Oak Table' },
    { role: 'heading' as const, title: 'Oak Table' },
    { role: 'heading' as const, title: 'Oak Table' },
    { role: 'heading' as const, title: 'Blue Chair' },
  ]
  expect(selectPublicData({ ...rule, different: true }, mixed)?.query).toBe('Blue Chair')
  expect(selectPublicData({ ...rule, different: true }, mixed.slice(0, 3))).toBeUndefined()
  expect(
    selectPublicData({ ...rule, different: true }, [
      { role: 'link', title: 'Oak Table' },
      { role: 'heading', title: 'Blue Chair' },
    ])?.query,
  ).toBe('Blue Chair')
})
it('consumes a binding once on the intended page and rejects changed parameters or operations', () => {
  const context = { world: { page: {} }, inputs: { value: 'original' } } as unknown as BrowserOperationContext
  const other = { ...context, world: { ...context.world, page: { ...context.world.page } } }
  const bind = () =>
    bindVerifiedStep(context.world.page, {
      operation: 'fill',
      input: { name: 'value', approved: 'original', current: 'changed' },
    })
  bind()
  expect(resolveVerifiedStep('fill@1', other)).toBe(other)
  expect(resolveVerifiedStep('fill@1', context).inputs.value).toBe('changed')
  expect(resolveVerifiedStep('fill@1', context)).toBe(context)
  bind()
  expect(() => resolveVerifiedStep('click@1', context)).toThrow('operation changed')
  bind()
  expect(() => resolveVerifiedStep('fill@1', { ...context, inputs: { value: 'different' } })).toThrow(
    'operation changed',
  )
})

it('preserves approved paths and facets when binding a current query', () => {
  expect(bindSearchDestination('/find?sort=recent&searchTerm=Oak+Table&page=2#top', 'Oak Table', 'Blue Chair')).toBe(
    '/find?sort=recent&searchTerm=Blue+Chair&page=2#top',
  )
  expect(bindSearchDestination('/find?tag=Oak%20Table&s=Oak%20Table', 'Oak Table', 'Blue Chair')).toBe(
    '/find?tag=Oak%20Table&s=Blue%20Chair',
  )
  expect(bindSearchDestination('/search/Oak%20Table', 'Oak Table', 'Blue Chair')).toBe('/search/Blue%20Chair')
  expect(bindSearchDestination('/products/Oak', 'Oak', 'Other')).toBe('/products/Oak')
  expect(bindSearchDestination('/find?q=Oak&q=Oak', 'Oak', 'Other')).toBe('/find?q=Oak&q=Oak')
  expect(() => bindSearchDestination('//other.invalid/?q=Oak', 'Oak', 'Other')).toThrow()
})
