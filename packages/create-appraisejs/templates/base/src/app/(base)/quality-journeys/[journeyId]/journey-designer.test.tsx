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
  status: 'QUESTIONS',
  questions: [question],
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
  it('shows earlier checks only as unverified suggestions for a single matching environment and route', () => {
    const candidate = { subject: 'Header field', signal: 'Accepted text', action: 'fill' }
    const { rerender } = render(<JourneyDesigner {...scope} view={{ ...view, candidates: [candidate] }} />)
    expect(screen.getByLabelText('Unverified suggestions')).toHaveTextContent('Header field')
    expect(screen.getByLabelText('Visible name')).toHaveValue('')
    expect(screen.getByRole('checkbox', { name: /I authorize/ })).not.toBeChecked()
    rerender(<JourneyDesigner {...scope} view={{ ...view, candidates: [candidate], routes: ['/one', '/two'] }} />)
    expect(screen.queryByText(/Header field/)).toBeNull()
    expect(mocks.save).not.toHaveBeenCalled()
  })
  it('keeps reviewed examples fixed when resolving a preparation discrepancy', async () => {
    const user = userEvent.setup()
    render(<JourneyDesigner {...scope} view={disputed} preparing />)
    await user.click(screen.getByRole('button', { name: 'Expected change' }))
    expect(screen.queryByLabelText('Probe text')).toBeNull()
    expect(screen.queryByText('Invalidate this claim')).toBeNull()
    const grant = screen.getByRole('checkbox', { name: /I authorize/ })
    expect(grant).toHaveAccessibleName(/load assets and read API data from this site/)
    await user.click(grant)
    await user.click(screen.getByRole('button', { name: 'Save answer' }))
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

  it('requires explicit scope and grants and binds four separate search checks to the current revision', async () => {
    const user = userEvent.setup()
    render(<JourneyDesigner {...scope} view={view} />)
    await user.click(screen.getByRole('radio', { name: 'Search' }))
    for (const [label, value] of Object.entries({
      'Probe text': 'Plum',
      'Known query': 'Apricot',
      'Known title': 'Apricot Jam',
      'Detail path': '/posts/apricot',
      'No-match query': 'Quince',
      'Empty state': 'No posts found',
      'Blank input behavior': 'All posts',
    })) {
      await user.type(screen.getByLabelText(label), value)
    }
    const start = screen.getByRole('button', { name: 'Start design' })
    await user.click(start)
    expect(mocks.save).not.toHaveBeenCalled()
    await user.click(screen.getByRole('checkbox', { name: /I authorize/ }))
    await user.click(start)
    expect(mocks.save).toHaveBeenCalledWith({
      journeyId: 'journey',
      projectId: 'project',
      expectedStateHash: 'state',
      version: 4,
      command: {
        type: 'authorize',
        environmentId: 'site',
        allowSearch: true,
        loadResources: true,
        probes: [
          { id: 'header', kind: 'fill', region: 'header', query: 'Plum' },
          {
            id: 'known',
            kind: 'detail',
            region: 'main',
            query: 'Apricot',
            expected: 'Apricot Jam',
            detailRoute: '/posts/apricot',
          },
          { id: 'empty', kind: 'empty', region: 'main', query: 'Quince', expected: 'No posts found' },
          { id: 'blank', kind: 'blank', region: 'main', expected: 'All posts' },
        ].map(check => ({ ...check, route: '/explore', requirementIds: ['r'] })),
      },
    })
  })
  it('blocks incomplete coverage and rejects private examples before dispatch', async () => {
    const user = userEvent.setup()
    render(
      <JourneyDesigner
        {...scope}
        view={{ ...view, requirements: [...view.requirements, { id: 'r2', label: 'Check stock' }] }}
      />,
    )
    await user.type(screen.getByLabelText('Visible name'), 'password')
    await user.click(screen.getByLabelText('Check stock'))
    await user.click(screen.getByRole('checkbox', { name: /I authorize/ }))
    const start = screen.getByRole('button', { name: 'Start design' })
    await user.click(start)
    expect(screen.getByRole('alert')).toHaveTextContent('uncovered requirement')
    await user.click(screen.getByLabelText('Anonymous public search'))
    expect(screen.getByRole('checkbox', { name: /I authorize/ })).not.toBeChecked()
    await user.click(screen.getByRole('checkbox', { name: /I authorize/ }))
    await user.click(start)
    expect(screen.getByRole('alert')).toHaveTextContent('short public examples')
    expect(mocks.save).not.toHaveBeenCalled()
  })
  it('keeps suspected regressions open with prior choice locked and retains the original expectation', async () => {
    const user = userEvent.setup()
    const { rerender } = render(<JourneyDesigner {...scope} view={disputed} />)
    const card = within(screen.getByRole('article', { name: 'Clarification for Header search' }))
    await user.click(card.getByText(/View observation/))
    expect(card.getByText('Find a title')).toBeVisible()
    expect(card.getByText(/Partial page/)).toBeVisible()
    await user.click(card.getByRole('button', { name: 'Possible regression' }))
    await user.type(card.getByLabelText('Your explanation'), 'Keep it')
    await user.click(card.getByRole('button', { name: 'Save answer' }))
    expect(mocks.save).toHaveBeenCalledWith(
      expect.objectContaining({
        command: { type: 'answer', questionId: 'question', choice: 'Possible regression', note: 'Keep it' },
      }),
    )
    rerender(
      <JourneyDesigner
        {...scope}
        view={{
          ...disputed,
          status: 'PAUSED',
          questions: [{ ...question, choice: 'Possible regression', note: 'Keep it' }],
        }}
      />,
    )
    const selected = screen.getByRole('button', { name: 'Possible regression' })
    expect(selected).toBeDisabled()
    expect(selected).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByRole('button', { name: 'Resume design' })).toBeNull()
    expect(screen.getByText('A header search field')).toBeVisible()
    expect(screen.getByText('Keep it')).toBeVisible()
  })
  it('requires permission to check a changed context and preserves approved requirement identity', async () => {
    const user = userEvent.setup()
    render(<JourneyDesigner {...scope} view={disputed} />)
    await user.click(screen.getByRole('button', { name: 'Different context or data' }))
    expect(screen.queryByRole('radio', { name: 'Page body' })).toBeNull()
    const submit = screen.getByRole('button', { name: 'Save answer' })
    await user.click(submit)
    expect(mocks.save).not.toHaveBeenCalled()
    await user.click(screen.getByRole('checkbox', { name: /I authorize/ }))
    await user.click(submit)
    expect(mocks.save).toHaveBeenCalledWith(
      expect.objectContaining({
        command: {
          type: 'answer',
          questionId: 'question',
          choice: 'Different context or data',
          note: '',
        },
      }),
    )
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
