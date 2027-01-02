import { describe, expect, it } from 'vitest'
import { designProbeSchema } from './designer'
import { dynamicSearchPhrases, queryDescription, searchSteps } from './search-steps'

describe('current-public-title regression variants', () => {
  it.each([
    ['WORD', 'the longest word in the first visible public article title'],
    ['WORD_PAIR', 'the longest word and its adjacent word in the first visible public article title'],
    ['WORD_SPACE', 'the longest word in the first visible public article title followed by a space'],
    ['DEHYPHENATED', 'the first visible public article title with hyphens replaced by spaces'],
  ] as const)('%s has a stable reviewed step description', (variant, description) => {
    const probe = designProbeSchema.parse({
      id: 'derived',
      kind: 'search',
      route: '/explore',
      fieldName: 'Search posts',
      region: 'header',
      requirementIds: ['header-search'],
      query: 'approved example',
      expected: 'approved article',
      dataRule: { source: 'public', first: true, articlesOnly: true, variant },
    })
    expect(queryDescription(probe)).toBe(description)
    expect(searchSteps(probe)[0]?.[0]).toBe('Focus the header search field and type ' + description)
    expect(dynamicSearchPhrases.has(description)).toBe(true)
  })
})
