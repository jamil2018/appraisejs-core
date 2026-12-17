import { it, expect } from 'vitest'
import { workspaceTitle, suggestedTitle } from './workspace-title'

it('turns the original feature request into a stable local title', () => {
  const title = workspaceTitle('We need to start testing the search feature of blogen')
  expect(title).toBe('Blogen search tests')
  expect(workspaceTitle(title)).toBe(title)
  expect(workspaceTitle('Hi!')).toBe('Chat')
  expect(workspaceTitle('Hello! Please test checkout on https://example.com/?key=123')).toBe('Checkout tests')
})
it('accepts a concise title and rejects echoes, identifiers and multi-line output', () => {
  const request = 'Please test the search bar'
  expect(suggestedTitle('Search results coverage.', request)).toBe('Search results coverage')
  for (const value of [request, 'See https://test.example', 'password=hello', 'Results\nNotes', null])
    expect(suggestedTitle(value, request)).toBeUndefined()
})
