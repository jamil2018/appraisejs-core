// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { JourneyLiveBrowser } from './journey-live-browser'

afterEach(() => vi.unstubAllGlobals())

const view = { sequence: 4, path: '/account', personal: true, live: true, marks: [] }

it('covers a personal page until the person chooses to see it', async () => {
  const read = vi.fn(async (url: string) =>
    Response.json(url.includes('show=personal') ? { ...view, image: 'AA==' } : view),
  )
  vi.stubGlobal('fetch', read)
  render(<JourneyLiveBrowser journeyId="journey" projectId="project" />)
  fireEvent.click(await screen.findByRole('button', { name: 'Show page' }))
  expect(await screen.findByRole('img', { name: 'The page the agent is looking at' })).toBeVisible()
})

it('keeps the picture when the server reports it unchanged', async () => {
  const read = vi.fn(async (url: string) =>
    Response.json({ ...view, personal: false, ...(url.includes('after=0') && { image: 'AA==' }) }),
  )
  vi.stubGlobal('fetch', read)
  render(<JourneyLiveBrowser journeyId="journey" projectId="project" />)
  await screen.findByRole('img')
  await vi.waitFor(() => expect(read.mock.calls.length).toBeGreaterThan(2), 3000)
  expect(read.mock.calls.at(-1)![0]).toContain('after=4')
  expect(screen.getByRole('img')).toBeVisible()
})
