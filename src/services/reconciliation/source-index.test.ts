import { expect, it } from 'vitest'
import { indexSource, resolveSource } from './source-index'

it('indexes static dependencies, named symbols and feature anchors without collecting prose', () => {
  const source = `
    import { load } from './loader'
    export { findUser } from '../user'
    export * from './shared'
    const legacy = require('./legacy')
    const delayed = import('./delayed')
    export function SearchPage() {
      const label = 'an arbitrary descriptive sentence'
      return <a href="/search" data-testid="search-link">{label}</a>
    }
    export const useSearch = () => load()
    class SearchController {}
    import('./' + label)
  `
  const result = indexSource('src/search.tsx', source)
  expect(result.imports).toEqual(['./loader', '../user', './shared', './legacy', './delayed'])
  expect(result.anchors).toEqual(
    expect.arrayContaining(['SearchPage', 'useSearch', 'SearchController', '/search', 'search-link']),
  )
  expect(result.anchors).not.toContain('an arbitrary descriptive sentence')
  expect(result.symbols).toEqual(
    expect.arrayContaining([
      { name: 'SearchPage', start: 7, end: 10 },
      { name: 'useSearch', start: 11, end: 11 },
      { name: 'SearchController', start: 12, end: 12 },
    ]),
  )
  expect(result.partial).toBe(true)
})

it('marks invalid and unsupported input partial without treating text as executable code', () => {
  expect(indexSource('README.md', "require('fake')")).toEqual({ imports: [], anchors: [], symbols: [], partial: true })
  expect(indexSource('broken.ts', 'function =')).toEqual({ imports: [], anchors: [], symbols: [], partial: true })
  expect(indexSource('valid.ts', "export const found = import('local')").partial).toBe(false)
})

it('resolves relative, index and configured aliases only from the supplied file inventory', () => {
  const files = new Set([
    'src/pages/search.tsx',
    'src/lib/index.ts',
    'src/pages/helper.ts',
    'src/shared/filter.ts',
    'src/feature/route.ts',
  ])
  const config = `{
    // TypeScript project aliases
    "compilerOptions": {
      "baseUrl": ".",
      "paths": { "~/*": ["src/shared/*"], "@/*": ["src/*"], },
    }
  }`
  expect(resolveSource('src/pages/search.tsx', './helper', files)).toBe('src/pages/helper.ts')
  expect(resolveSource('src/pages/search.tsx', '../lib', files)).toBe('src/lib/index.ts')
  expect(resolveSource('src/pages/search.tsx', '~/filter', files, config)).toBe('src/shared/filter.ts')
  expect(resolveSource('src/pages/search.tsx', '@/feature/route', files, config)).toBe('src/feature/route.ts')
  expect(resolveSource('src/pages/search.tsx', '@/feature/route', files)).toBe('src/feature/route.ts')
  expect(resolveSource('src/pages/search.tsx', '../../outside', files)).toBeUndefined()
  expect(resolveSource('src/pages/search.tsx', 'missing-package', files, config)).toBeUndefined()
  expect(resolveSource('src/pages/search.tsx', '@/feature/route', files, '{ invalid')).toBe('src/feature/route.ts')
  expect(resolveSource('src/pages/search.tsx', '~/filter', files, '{"compilerOptions":{"paths":null}}')).toBeUndefined()
  expect(
    resolveSource(
      'src/pages/search.tsx',
      '~/filter',
      files,
      '{"compilerOptions":{"baseUrl":{},"paths":{"~/*":[null]}}}',
    ),
  ).toBeUndefined()
})

it('bounds oversized input and resolves repeated imports with a cached configuration', () => {
  expect(indexSource('huge.ts', 'a'.repeat(1_000_001)).partial).toBe(true)
  const files = new Set(['src/shared/filter.ts'])
  const config = '{"compilerOptions":{"paths":{"~/*":["src/shared/*"]}}}'
  expect(resolveSource('src/app.ts', '~/filter', files, config)).toBe('src/shared/filter.ts')
  expect(resolveSource('src/app.ts', '~/filter', files, config)).toBe('src/shared/filter.ts')
})
