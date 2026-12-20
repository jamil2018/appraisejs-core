// @vitest-environment jsdom

import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DesignerView } from '@/lib/quality-journey/designer'
import { JourneyDesigner } from './journey-designer'

const mocks = vi.hoisted(() => ({ save: vi.fn(), refresh: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.refresh }) }))
vi.mock('@/actions/coordinator/journey-designer-actions', () => ({ saveJourneyDesignerAction: mocks.save }))

const scope = { journeyId: 'journey', projectId: 'project', stateHash: 'state', editable: true }
const view: DesignerView = {
  status: 'AUTHORIZE',
  version: 4,
  routes: ['/explore'],
  environments: [{ id: 'site', origin: 'https://example.test' }],
  requirements: [{ id: 'r', label: 'Anonymous public search' }],
  observations: [],
  probes: [],
  questions: [],
  checks: [],
  checkpoints: [],
}
const question: DesignerView['questions'][number] = {
  id: 'question',
  probeId: 'header',
  open: true,
  prior: 'A header search field',
  current: 'One field in the page body',
  reason: 'FIELD_MOVED',
  observationIds: ['obs'],
  choice: null,
  note: '',
}
const disputed: DesignerView = {
  ...view,
  status: 'ATTENTION',
  issues: [{ ...question, kind: 'technical', reason: 'INCOMPLETE_STATE', attempts: 3 }],
  probes: [{ id: 'header', kind: 'fill', requirementIds: ['r'], route: '/explore', query: 'Plum', region: 'header' }],
  observations: [
    {
      id: 'obs',
      route: '/explore',
      capturedAt: '2026-12-01T11:09:08.000Z',
      complete: false,
      tree: [{ name: 'Find a title', role: 'searchbox', region: 'main', enabled: true }],
    },
  ],
}
beforeEach(() => {
  vi.clearAllMocks()
  mocks.save.mockResolvedValue({ success: true })
})

describe('Journey designer', () => {
  it('keeps known values when only a fixed no-match term is missing', async () => {
    render(
      <JourneyDesigner
        {...scope}
        view={{
          ...view,
          searchRequest: {
            match: true,
            empty: true,
            page: 'https://example.test/',
            label: 'Search posts',
            known: { title: 'Cedar Desk', emptyMessage: 'No posts found' },
          },
        }}
      />,
    )
    expect(screen.getByLabelText('Search term with a match')).toHaveValue('Cedar Desk')
    expect(screen.getByLabelText('Exact title of a matching result')).toHaveValue('Cedar Desk')
    expect(screen.getByLabelText('Exact no-results message')).toHaveValue('No posts found')
    await userEvent.type(screen.getByLabelText('Search term with no matches'), 'zzfixture')
    await userEvent.click(screen.getByRole('button', { name: 'Check these searches' }))
    expect(mocks.save).toHaveBeenCalledWith(
      expect.objectContaining({
        command: {
          type: 'searchExamples',
          match: { query: 'Cedar Desk', expected: 'Cedar Desk' },
          empty: { query: 'zzfixture', expected: 'No posts found' },
        },
      }),
    )
  })

  it('offers a manual retry only after automatic data discovery is exhausted', async () => {
    render(
      <JourneyDesigner
        {...scope}
        view={{
          ...view,
          searchRequest: {
            match: true,
            empty: true,
            page: 'https://example.test/',
            label: 'Search posts',
            discovery: { exhausted: true, needsMessage: false },
          },
        }}
      />,
    )
    expect(screen.queryByRole('textbox')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Retry discovery' }))
    await waitFor(() =>
      expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ command: { type: 'discoverExamples' } })),
    )
  })

  it('shows no setup form or manual start for routine checks', () => {
    render(<JourneyDesigner {...scope} view={{ ...view, automatic: true }} />)
    expect(screen.queryByRole('form')).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
    expect(mocks.save).not.toHaveBeenCalled()
  })
  it('does not advise signing out when no design checks exist', () => {
    render(<JourneyDesigner {...scope} view={view} />)
    expect(screen.getByRole('status')).toHaveTextContent('No automatic design checks are available')
    expect(screen.getByRole('status')).not.toHaveTextContent('signed-out visitors')
  })
  it('keeps reviewed examples fixed when resolving a preparation discrepancy', async () => {
    const user = userEvent.setup()
    render(
      <JourneyDesigner
        {...scope}
        view={{ ...disputed, issues: [{ ...question, kind: 'review', reason: 'BINDING_CHANGED' }] }}
        preparing
      />,
    )
    await user.click(screen.getByRole('button', { name: 'Request a fresh scenario review' }))
    expect(screen.queryByLabelText('Probe text')).toBeNull()
    expect(screen.queryByText('Invalidate this claim')).toBeNull()
    expect(mocks.save).toHaveBeenCalledWith(
      expect.objectContaining({
        command: { type: 'answer', questionId: 'question', choice: 'Expected change', note: '' },
      }),
    )
  })

  it('refreshes once when a preparation recheck asks a new question without moving the lifecycle', async () => {
    vi.useFakeTimers()
    const fetch = vi.fn().mockResolvedValueOnce(
      Response.json({
        journeyId: scope.journeyId,
        projectId: scope.projectId,
        status: 'QUESTIONS',
        version: view.version + 1,
      }),
    )
    vi.stubGlobal('fetch', fetch)
    try {
      const { unmount } = render(
        <JourneyDesigner {...scope} preparing watchPreparation view={{ ...view, status: 'READY' }} />,
      )
      await act(async () => {
        await vi.advanceTimersByTimeAsync(9000)
      })
      expect(fetch).toHaveBeenCalledTimes(1)
      expect(mocks.refresh).toHaveBeenCalledTimes(1)
      expect(mocks.save).not.toHaveBeenCalled()
      unmount()
    } finally {
      vi.useRealTimers()
      vi.unstubAllGlobals()
    }
  })
  it('shows only the active Journey’s fresh preview and stops polling on unmount', async () => {
    vi.useFakeTimers()
    const observation = disputed.observations[0]
    const response = {
      status: 'RUNNING',
      journeyId: scope.journeyId,
      projectId: scope.projectId,
      observation,
      version: view.version,
    }
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ ...response, projectId: 'another' }))
      .mockResolvedValueOnce(Response.json({ ...response, version: 1 }))
      .mockResolvedValueOnce(Response.json(response))
    vi.stubGlobal('fetch', fetch)
    try {
      const { unmount } = render(<JourneyDesigner {...scope} view={{ ...view, status: 'RUNNING' }} />)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4000)
      })
      expect(screen.queryByText('Find a title')).toBeNull()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000)
      })
      expect(screen.getByText('Find a title')).toBeVisible()
      unmount()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000)
      })
      expect(fetch).toHaveBeenCalledTimes(3)
      expect(mocks.save).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
      vi.unstubAllGlobals()
    }
  })

  it('asks once for an unexpected request without granting general access', async () => {
    const permission = {
      page: 'https://example.test/',
      action: 'Click “Popular”',
      once: 'POST https://example.test/vote',
      fingerprint: 'sha256:' + 'a'.repeat(64),
    }
    render(<JourneyDesigner {...scope} view={{ ...disputed, permission, retryInspection: true }} />)
    expect(screen.getByText(permission.once)).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Retry design' })).toBeNull()
    expect(mocks.save).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Allow once' }))
    expect(mocks.save).toHaveBeenCalledWith(
      expect.objectContaining({ command: { type: 'allowEffect', fingerprint: permission.fingerprint } }),
    )
  })
  it('allows pausing a sensitive page and only submits the exact server permission on consent', async () => {
    const user = userEvent.setup()
    const permission = { page: 'https://example.test/billing', fingerprint: 'sha256:' + 'a'.repeat(64) }
    render(<JourneyDesigner {...scope} view={{ ...view, permission }} />)
    expect(screen.getByText(permission.page)).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Not now' }))
    expect(mocks.save).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Review access' }))
    await user.click(screen.getByRole('button', { name: 'Allow exploration and sharing' }))
    expect(mocks.save).toHaveBeenCalledWith(
      expect.objectContaining({ command: { type: 'allowPage', fingerprint: permission.fingerprint } }),
    )
  })
  it('refreshes the saved assignment version only for recoverable updates', async () => {
    const user = userEvent.setup()
    const { rerender } = render(
      <JourneyDesigner {...scope} view={{ ...view, status: 'READY', discoveryRecovery: 'BLOCKED' }} />,
    )
    expect(screen.queryByRole('button', { name: 'Refresh and continue' })).toBeNull()
    rerender(<JourneyDesigner {...scope} view={{ ...view, status: 'READY', discoveryRecovery: 'REFRESH' }} />)
    await user.click(screen.getByRole('button', { name: 'Refresh and continue' }))
    expect(mocks.save).toHaveBeenCalledWith(
      expect.objectContaining({ version: view.version, command: { type: 'refreshDiscovery' } }),
    )
  })
  it('explains a blocked background request once without asking for a product decision', () => {
    const issue = { ...question, kind: 'access' as const, reason: 'OPAQUE_REQUEST_BLOCKED' }
    render(<JourneyDesigner {...scope} view={{ ...disputed, issues: [issue, { ...issue, id: 'second' }] }} />)
    expect(screen.getByText(/tried to send data in the background/)).toBeVisible()
    expect(screen.queryByText('Expected change')).toBeNull()
  })
  it('explains recovery without asking for new criteria after a blocked request', async () => {
    const user = userEvent.setup()
    render(
      <JourneyDesigner
        {...scope}
        view={{
          ...disputed,
          retryInspection: true,
          issues: [{ ...question, kind: 'access', reason: 'UNAPPROVED_REQUEST' }],
        }}
      />,
    )
    expect(screen.getByText(/Only unfinished checks/)).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Retry design' }))
    expect(mocks.save).toHaveBeenCalledWith(
      expect.objectContaining({ version: view.version, command: { type: 'retryInspection' } }),
    )
  })
  it('offers retry instead of requesting a product decision on a failed page load', async () => {
    const user = userEvent.setup()
    render(<JourneyDesigner {...scope} view={{ ...disputed, retryInspection: true }} />)
    expect(screen.queryByText('Expected change')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Retry design' }))
    expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ command: { type: 'retryInspection' } }))
  })
  it('keeps a closed technical failure in evidence without leaving a disabled question after retry', async () => {
    const user = userEvent.setup()
    render(
      <JourneyDesigner
        {...scope}
        view={{
          ...disputed,
          status: 'READY',
          issues: [],
          questions: [{ ...question, open: false, reason: 'INCOMPLETE_STATE' }],
          observations: [
            {
              ...disputed.observations[0],
              tree: [
                { role: 'link', region: 'main', name: 'Explore', enabled: false },
                { role: 'link', region: 'main', name: '', enabled: false },
                { role: 'button', region: 'header', name: '', enabled: true },
              ],
            },
          ],
          checks: [
            {
              id: 'check',
              probeId: 'header',
              claimRevisionId: '',
              subject: 'Visible control',
              signal: 'No reliable observation',
              status: 'UNRESOLVED',
              observationIds: ['obs'],
              reused: false,
            },
          ],
        }}
      />,
    )
    expect(screen.queryByRole('article')).toBeNull()
    expect(screen.queryByText('Expected change')).toBeNull()
    const summary = screen.getByText(/Browser preview/)
    await user.click(summary)
    const preview = within(summary.closest('details')!)
    expect(preview.getByText('Unavailable in this view')).toBeVisible()
    expect(preview.getByText(/2 elements have no saved label/)).toBeVisible()
    expect(screen.queryByText('Name withheld')).toBeNull()
    expect(screen.queryByText('Disabled')).toBeNull()
    await user.click(screen.getByText(/Product knowledge and evidence/))
    expect(screen.getByText('No reliable observation')).toBeVisible()
  })
  it('retains past decisions as history without answer controls', async () => {
    const user = userEvent.setup()
    render(
      <JourneyDesigner
        {...scope}
        view={{
          ...disputed,
          status: 'PAUSED',
          issues: [],
          questions: [{ ...question, open: false, choice: 'Expected change', note: 'The field moved' }],
        }}
      />,
    )
    await user.click(screen.getByText('Previous design answers'))
    expect(screen.getByText('The field moved')).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Expected change' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Resume design' })).toBeEnabled()
  })
  it('reports the discrepancy with the actual input and keeps the expected result', () => {
    render(
      <JourneyDesigner
        {...scope}
        view={{
          ...disputed,
          issues: [{ ...question, kind: 'regression', reason: 'SIGNAL_NOT_FOUND', outcome: 'Show the matching item' }],
        }}
      />,
    )
    expect(screen.getByRole('region', { name: /Potential regression/ })).toHaveTextContent('Show the matching item')
    expect(screen.getByText(/“Plum”/)).toBeVisible()
    expect(screen.queryByText('Save answer')).toBeNull()
    expect(screen.queryByText('Expected change')).toBeNull()
  })
  it('keeps a completed interaction finding visible without asking for another design attempt', () => {
    render(
      <JourneyDesigner
        {...scope}
        view={{
          ...disputed,
          status: 'READY',
          issues: [{ ...question, open: false, kind: 'regression', reason: 'SIGNAL_NOT_FOUND' }],
        }}
      />,
    )
    expect(screen.getByRole('region', { name: /Potential regression/ })).toHaveTextContent(
      'The test will check the original expected result',
    )
    expect(screen.queryByRole('button', { name: 'Retry design' })).toBeNull()
  })
  it('asks a concrete question only when two locations match, sending just the selected option', async () => {
    const user = userEvent.setup()
    const fingerprint = 'sha256:' + 'a'.repeat(64)
    render(
      <JourneyDesigner
        {...scope}
        view={{
          ...view,
          targetChoice: {
            name: 'Latest',
            action: 'Click Latest.',
            route: '/catalog',
            expected: 'New catalog appears',
            options: [
              { label: 'Header · Latest', fingerprint },
              { label: 'Page body · Latest', fingerprint: 'sha256:' + 'b'.repeat(64) },
            ],
          },
        }}
      />,
    )
    expect(screen.getByText('Which “Latest” control should Journey use on /catalog?')).toBeVisible()
    const submit = screen.getByRole('button', { name: 'Use selected control' })
    expect(submit).toBeDisabled()
    await user.click(screen.getByText('Header · Latest'))
    await user.click(submit)
    expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ command: { type: 'chooseTarget', fingerprint } }))
  })
  it('keeps page recovery automatic until its retry budget is spent', async () => {
    const user = userEvent.setup()
    const interrupted = { ...view, status: 'ATTENTION' as const, retryInspection: true, interruptedPage: '/catalog' }
    const { rerender } = render(<JourneyDesigner {...scope} view={{ ...interrupted, automatic: true }} />)
    expect(screen.queryByRole('button', { name: 'Retry page load' })).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    rerender(<JourneyDesigner {...scope} view={{ ...interrupted, automatic: false }} />)
    expect(screen.getByRole('alert')).toHaveTextContent('after three attempts')
    await user.click(screen.getByRole('button', { name: 'Retry page load' }))
    expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ command: { type: 'retryInspection' } }))
  })
  it('cannot replay uncertain work after an interrupted resume or an unknown effect', async () => {
    const user = userEvent.setup()
    mocks.save.mockRejectedValueOnce(new Error('transport'))
    const { rerender } = render(<JourneyDesigner {...scope} view={{ ...view, status: 'PAUSED' }} />)
    const resume = screen.getByRole('button', { name: 'Resume design' })
    await user.click(resume)
    await waitFor(() => expect(resume).toBeDisabled())
    expect(screen.getByRole('alert')).toHaveTextContent('interrupted')
    rerender(<JourneyDesigner {...scope} view={{ ...view, status: 'UNKNOWN' }} />)
    expect(screen.queryByRole('button', { name: 'Resume design' })).toBeNull()
    expect(mocks.save).toHaveBeenCalledTimes(1)
  })
})
