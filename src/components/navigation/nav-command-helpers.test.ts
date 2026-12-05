import { describe, expect, it } from 'vitest'

import { getNavigationCommandGroups, getSidebarNavigationSections, searchCommandItems } from './nav-command-helpers'

describe('getSidebarNavigationSections', () => {
  it('exposes the project quality-control routes', () => {
    const sections = getSidebarNavigationSections()
    const control = sections.find(section => section.label === 'Control')

    expect(control?.items.map(item => item.label)).toEqual(['Dashboard', 'Chats', 'Quality Journeys', 'Collaboration'])
    expect(control?.items.map(item => item.href)).toEqual([
      '/dashboard',
      '/conversations',
      '/quality-journeys',
      '/collaboration',
    ])
  })

  it('keeps contextual tools out of the command palette and indexes Help aliases', () => {
    const sections = getSidebarNavigationSections()
    const library = sections.find(section => section.label === 'Library')
    const items = getNavigationCommandGroups().flatMap(group => group.items)

    expect(library?.items.map(item => item.label)).toEqual(['Project knowledge', 'Locators', 'Modules'])
    expect(items.find(item => item.href === '/help')?.keywords).toEqual(expect.arrayContaining(['setup', 'glossary']))
    expect(items.map(item => item.href)).not.toContain('/tags')
    expect(items.map(item => item.href)).not.toContain('/locator-groups')
    expect(items.map(item => item.href)).not.toContain('/environments')
    expect(items.some(item => /^\/(?:step-definitions|template-test-cases)(?:\/|$)/.test(item.href))).toBe(false)
    expect(searchCommandItems.some(item => /template/i.test(item.label))).toBe(false)
  })
})
