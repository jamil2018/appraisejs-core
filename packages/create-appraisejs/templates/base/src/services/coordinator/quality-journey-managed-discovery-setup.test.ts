import { expect, it } from 'vitest'

import { chooseGroupDestination, selectJourneyModule } from './quality-journey-managed-discovery-setup'

const modules = [
  { id: 'checkout', name: 'Checkout' },
  { id: 'search', name: 'Search' },
  { id: 'fallback', name: 'Journey checks' },
]

it('reuses a named feature module before the Journey fallback', () => {
  expect(selectJourneyModule(modules, 'Test the search feature again', '/explore')?.id).toBe('search')
  expect(selectJourneyModule(modules, 'Test product discovery', '/search')?.id).toBe('search')
  expect(() => selectJourneyModule(modules, 'Test the search feature again', '/checkout')).toThrow('different modules')
})

it('recognizes a project-prefixed feature module without partial-word collisions', () => {
  const scoped = [
    { id: 'blogen-search', name: 'Blogen Search' },
    { id: 'research', name: 'Research' },
    { id: 'fallback', name: 'Journey checks' },
  ]
  expect(selectJourneyModule(scoped, 'Test search', '/explore')?.id).toBe('blogen-search')
  expect(selectJourneyModule(scoped, 'Test Blogen Search', '/explore')?.id).toBe('blogen-search')
  expect(selectJourneyModule(scoped, 'Test research', '/explore')?.id).toBe('research')
  expect(
    selectJourneyModule(
      [
        { id: 'search', name: 'Search' },
        { id: 'advanced', name: 'Advanced Search' },
      ],
      'Test Advanced Search',
      '/explore',
    )?.id,
  ).toBe('advanced')
})

it('refuses ambiguous module placement', () => {
  expect(() =>
    selectJourneyModule(
      [
        { id: 'one', name: 'Search' },
        { id: 'two', name: 'Search' },
      ],
      'Test Search',
      '/explore',
    ),
  ).toThrow('More than one module')
  expect(selectJourneyModule(modules, 'Test payments', '/pay')?.id).toBe('fallback')
  expect(selectJourneyModule([{ id: 'only', name: 'Checkout' }], 'Test payments', '/pay')?.id).toBe('only')
})

it('keeps a feature on the correct module even when a different feature already uses the page', () => {
  const groups = [{ moduleId: 'fallback' }]
  expect(chooseGroupDestination(modules, groups, 'Test Search', '/')).toMatchObject({
    group: undefined,
    module: modules[1],
  })
  expect(chooseGroupDestination(modules, [...groups, { moduleId: 'search' }], 'Test Search', '/').group?.moduleId).toBe(
    'search',
  )
  expect(chooseGroupDestination(modules, groups, 'Test product discovery', '/', modules[1]).module?.id).toBe('search')
  expect(chooseGroupDestination([modules[0]], groups, 'Test the Billing feature', '/').name).toBe('Billing')
})

it('refuses conflicting saved and current feature evidence', () => {
  expect(() => chooseGroupDestination(modules, [], 'Test Search feature for payments', '/', modules[0])).toThrow(
    'mapping conflicts',
  )
})
