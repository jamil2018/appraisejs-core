import { describe, expect, it } from 'vitest'

import { getNavigationCommandGroups, getSidebarNavigationSections, searchCommandItems } from './nav-command-helpers'

describe('getSidebarNavigationSections', () => {
  it('exposes the project quality-control routes', () => {
    const sections = getSidebarNavigationSections()
    const control = sections.find(section => section.label === 'Control')

    expect(control?.items.map(item => item.label)).toEqual(['Dashboard', 'New chat', 'New journey', 'Integrations'])
    expect(control?.items.map(item => item.href)).toEqual([
      '/dashboard',
      '/conversations/new',
      '/quality-journeys/new',
      '/collaboration',
    ])
  })

  it('indexes asset editors and Help aliases without expanding the sidebar', () => {
    const sections = getSidebarNavigationSections()
    const library = sections.find(section => section.label === 'Library')
    const items = getNavigationCommandGroups().flatMap(group => group.items)

    expect(library?.items.map(item => item.label)).toEqual(['Project knowledge', 'Environments', 'Locators', 'Modules'])
    expect(items.find(item => item.href === '/help')?.keywords).toEqual(expect.arrayContaining(['setup', 'glossary']))
    expect(sections.find(section => section.label === 'System')?.items.map(item => item.href)).not.toContain(
      '/collaboration/ai-providers',
    )
    expect(
      getNavigationCommandGroups()
        .find(group => group.heading === 'Integrations')
        ?.items.map(item => item.href),
    ).toContain('/collaboration/ai-providers')
    expect(items.filter(item => item.href === '/collaboration/ai-providers')).toHaveLength(1)
    expect(items.map(item => item.href)).not.toContain('/collaboration/github')
    expect(items.map(item => item.href)).toEqual(
      expect.arrayContaining(['/tags', '/locator-groups', '/actions', '/template-test-cases']),
    )
    expect(getNavigationCommandGroups('tag').flatMap(group => group.items)[0]?.href).toBe('/tags')
    expect(items.filter(item => item.href === '/environments')).toHaveLength(1)
    expect(searchCommandItems.some(item => /template/i.test(item.label))).toBe(false)
  })
})
