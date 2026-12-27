// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import type { HelperReview } from '@/services/github-setup/scenario-helper-review'

import { ScenarioHelperProposalJobs } from './scenario-helper-proposal-jobs'

const helper = {
  revision: 'a'.repeat(64),
  previewHash: 'b'.repeat(64),
  status: 'unresolved',
  consumers: [{ id: 'caller-one' }, { id: 'caller-two' }],
} as HelperReview
const props = { helper, projectId: 'project-a', view: 'staged' as const }

afterEach(() => vi.unstubAllGlobals())

it('shows a durable queued job, permits cancellation, and retains two revisions after reload', async () => {
  let active: { attempt: string; state: string } | null = null
  const history: {
    attempt: string
    proposal: {
      revision: string
      name: string
      signature: string
      affected: { id: string; title: string; path: string; call: string }[]
    }
  }[] = []
  let count = 0
  const fetch = vi.fn(async (_url: string, options: RequestInit) => {
    const body = JSON.parse(String(options.body)) as { action: string; attempt?: string; name?: string }
    if (body.action === 'start') {
      active = { attempt: 'attempt-' + ++count, state: 'queued' }
      return Response.json({ status: 'queued', attempt: active.attempt })
    }
    if (body.action === 'cancel') {
      active = null
      return Response.json({ status: 'cancelled' })
    }
    if (body.action === 'advance') {
      const proposal = {
        revision: String(count).repeat(64),
        name: count === 2 ? 'verifyRouteAndTitle' : 'confirmRouteAndPageTitle',
        signature: count === 2 ? 'verifyRouteAndTitle(route, title)' : 'confirmRouteAndPageTitle({ route, title })',
        affected: [1, 2].map(id => ({
          id: String(id),
          title: 'Caller ' + id,
          path: 'scenario-' + id,
          call: 'call-' + id,
        })),
      }
      history.push({ attempt: body.attempt!, proposal })
      active = null
      return Response.json({ status: 'ready' })
    }
    return Response.json({ status: 'ok', history, active })
  })
  vi.stubGlobal('fetch', fetch)
  const view = render(<ScenarioHelperProposalJobs {...props} />)
  expect(await screen.findByText('No proposal revisions yet.')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Request shared helper proposal' }))
  expect(await screen.findByRole('button', { name: 'Generate proposal' })).toBeInTheDocument()
  view.unmount()
  render(<ScenarioHelperProposalJobs {...props} />)
  expect(await screen.findByRole('button', { name: 'Cancel job' })).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Cancel job' }))
  await waitFor(() => expect(screen.getByText('No proposal revisions yet.')).toBeInTheDocument())
  expect(history).toHaveLength(0)
  fireEvent.click(screen.getByRole('button', { name: 'Request shared helper proposal' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Generate proposal' }))
  expect(await screen.findByText(/Revision 1/)).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Revise proposal' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Generate proposal' }))
  expect(await screen.findByText(/Revision 2/)).toBeInTheDocument()
  expect(screen.getByText(/Revision 1/)).toBeInTheDocument()
  expect(fetch.mock.calls.map(([, options]) => JSON.parse(String(options.body)).action)).toContain('cancel')
})

it('shows a failed load and allows a user to reload it', async () => {
  let calls = 0
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json(++calls === 1 ? { status: 'unavailable' } : { status: 'ok', history: [], active: null }),
    ),
  )
  render(<ScenarioHelperProposalJobs {...props} />)
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not load')
  fireEvent.click(screen.getByRole('button', { name: 'Reload proposal jobs' }))
  expect(await screen.findByText('No proposal revisions yet.')).toBeInTheDocument()
})
