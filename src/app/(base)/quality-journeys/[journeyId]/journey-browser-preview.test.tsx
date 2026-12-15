// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { JourneyBrowserPreview } from './journey-browser-preview'

const read = vi.hoisted(() => vi.fn())
vi.mock('../quality-journey-discovery-browser-actions', () => ({ readJourneyBrowserPreviewAction: read }))

const props = { journeyId: 'journey', projectId: 'project', discoveryRevisionId: 'revision', inspecting: true }
it('shows a clean preview without a speculative warning', async () => {
  read.mockResolvedValue({ image: 'AA==', blocked: 0, unavailable: 0, stillLoading: false })
  render(<JourneyBrowserPreview {...props} />)
  expect(await screen.findByRole('img')).toBeVisible()
  expect(screen.getByRole('complementary').textContent).toBe('Browser preview')
})

it('reports observed blocks separately from server errors and unfinished loading', async () => {
  read.mockResolvedValue({ image: 'AA==', blocked: 2, unavailable: 1, stillLoading: true })
  render(<JourneyBrowserPreview {...props} />)
  expect(await screen.findByText(/Appraise blocked 2 requests/)).toBeVisible()
  expect(screen.getByText(/site returned an error for one request/)).toBeVisible()
  expect(screen.getByText(/page was still loading/)).toBeVisible()
})
