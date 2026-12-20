// @vitest-environment jsdom
import { render, screen, cleanup } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ServiceError } from '@/services/shared/errors'
import Page from './page'
const mocks = vi.hoisted(() => ({
  project: vi.fn(),
  list: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND')
  }),
}))
vi.mock('next/navigation', () => ({ notFound: mocks.notFound }))
vi.mock('@/lib/active-project', () => ({ requireActiveProject: mocks.project }))
vi.mock('@/services/coordinator/quality-journey-artifact-library-service', () => ({
  listQualityJourneyArtifactLibrary: mocks.list,
}))
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})
it('persists search and kind scope through inspection, export, and pagination', async () => {
  mocks.project.mockResolvedValue({ id: 'project one' })
  mocks.list.mockResolvedValue({
    kinds: ['JOURNEY_CLOSURE'],
    total: 100,
    offset: 40,
    limit: 40,
    entries: [
      {
        entryId: 'CLOSURE:one',
        kind: 'JOURNEY_CLOSURE',
        title: 'Closure receipt',
        sourceContentHash: 'sha256:receipt',
        createdAt: new Date('2026-09-05T00:00:00Z'),
      },
    ],
  })
  render(
    await Page({
      params: Promise.resolve({ journeyId: 'journey' }),
      searchParams: Promise.resolve({
        project: 'project one',
        kind: 'JOURNEY_CLOSURE',
        query: 'closure receipt',
        offset: '40',
      }),
    }),
  )
  expect(mocks.list).toHaveBeenCalledWith({
    journeyId: 'journey',
    targetProjectId: 'project one',
    kind: 'JOURNEY_CLOSURE',
    query: 'closure receipt',
    offset: 40,
  })
  expect(screen.getByRole('searchbox', { name: 'Search artifacts' })).toHaveValue('closure receipt')
  expect(screen.getByRole('link', { name: 'Inspect' })).toHaveAttribute(
    'href',
    '/quality-journeys/journey/artifacts/CLOSURE%3Aone?project=project+one&kind=JOURNEY_CLOSURE&query=closure+receipt&offset=40',
  )
  expect(screen.getByRole('link', { name: 'Next' })).toHaveAttribute(
    'href',
    '/quality-journeys/journey/artifacts?project=project+one&kind=JOURNEY_CLOSURE&query=closure+receipt&offset=80',
  )
  expect(screen.getByRole('link', { name: 'Previous' })).toHaveAttribute(
    'href',
    '/quality-journeys/journey/artifacts?project=project+one&kind=JOURNEY_CLOSURE&query=closure+receipt&offset=0',
  )
  expect(screen.getByRole('link', { name: 'Export JSON' })).toHaveAttribute(
    'href',
    '/quality-journeys/journey/artifacts/export?project=project%20one',
  )
  expect(screen.getByRole('link', { name: /all/i })).toHaveAttribute(
    'href',
    '/quality-journeys/journey/artifacts?project=project+one&query=closure+receipt',
  )
})
it('shows an empty history and normalizes an invalid offset', async () => {
  mocks.project.mockResolvedValue({ id: 'project' })
  mocks.list.mockResolvedValue({ kinds: [], total: 0, offset: 0, limit: 40, entries: [] })
  render(
    await Page({ params: Promise.resolve({ journeyId: 'journey' }), searchParams: Promise.resolve({ offset: '-2' }) }),
  )
  expect(mocks.list).toHaveBeenCalledWith(expect.objectContaining({ offset: 0 }))
  expect(screen.getByText('No matching artifacts')).toBeVisible()
  expect(screen.getByText('0 artifacts')).toBeVisible()
  expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled()
  expect(screen.queryByRole('link', { name: 'Previous' })).not.toBeInTheDocument()
  expect(screen.queryByRole('link', { name: 'Next' })).not.toBeInTheDocument()
})

it('returns a 404 when the project-scoped Journey is unavailable', async () => {
  mocks.project.mockResolvedValue({ id: 'project' })
  mocks.list.mockRejectedValue(new ServiceError('missing', 'NOT_FOUND'))

  await expect(Page({ params: Promise.resolve({ journeyId: 'missing' }) })).rejects.toThrow('NEXT_NOT_FOUND')
  expect(mocks.notFound).toHaveBeenCalledOnce()
  expect(mocks.list).toHaveBeenCalledWith(expect.objectContaining({ targetProjectId: 'project' }))
})

it('keeps other service failures in the error boundary', async () => {
  mocks.project.mockResolvedValue({ id: 'project' })
  const failure = new ServiceError('unavailable', 'INTERNAL')
  mocks.list.mockRejectedValue(failure)

  await expect(Page({ params: Promise.resolve({ journeyId: 'journey' }) })).rejects.toBe(failure)
  expect(mocks.notFound).not.toHaveBeenCalled()
})
