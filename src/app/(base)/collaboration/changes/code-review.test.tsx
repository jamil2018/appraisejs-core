// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { LocalCodeReview } from './code-review'

vi.mock('@/services/github-setup/local-code-review', () => ({ readConflictedPaths: async () => [] }))
vi.mock('@/services/github-setup/scenario-helper-review', () => ({
  readHelperScenarioReview: async () => ({
    snapshot: { files: [], revision: 'latest' },
    review: { revision: 'latest', scenarios: [{ id: 'basket' }] },
  }),
}))
vi.mock('@/services/github-setup/pull-code-review', () => ({}))
vi.mock('./review-files', () => ({ ReviewFiles: () => <p>Raw diff</p> }))
vi.mock('./scenario-walkthrough', () => ({
  ScenarioWalkthrough: ({ rawHref }: { rawHref: string }) => <a href={rawHref}>View source</a>,
}))
const project = {
  id: 'local',
  kind: 'LOCAL_WORKSPACE',
  source: 'url',
  displayName: 'Local',
  canonicalIdentity: 'local',
  canonicalPath: '/local',
  normalizedRemoteOrigin: null,
} as const
afterEach(cleanup)
it('opens a verified scenario by preference and binds file overrides to this revision and view', async () => {
  render(await LocalCodeReview({ project, view: 'staged', selection: { group: true, defaultGroup: true } }))
  expect(screen.getByRole('link', { name: 'By scenario' })).toHaveAttribute('aria-current', 'page')
  for (const name of ['By file', 'View source']) {
    const href = screen.getByRole('link', { name }).getAttribute('href')!
    expect(Object.fromEntries(new URL(href, 'https://example.test').searchParams)).toEqual({
      project: 'local',
      view: 'staged',
      group: 'file',
      scenario: 'basket',
      snapshot: 'latest',
    })
  }
})
it('never upgrades a stale scenario reference to a newer review', async () => {
  render(
    await LocalCodeReview({
      project,
      view: 'working',
      selection: { group: true, revision: 'old', scenario: 'basket' },
    }),
  )
  expect(screen.getByText(/could not be verified/)).toBeVisible()
  expect(screen.getByText('Raw diff')).toBeVisible()
  expect(screen.queryByText('View source')).toBeNull()
})
