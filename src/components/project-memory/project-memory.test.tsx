// @vitest-environment jsdom

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import type { View } from '@/services/project-memory/types'
import { askMemory, authorizeMemory, loadMemory, revokeMemory } from '@/actions/project-memory'
import { ProjectMemory } from './project-memory'

vi.mock('@/actions/project-memory', () => ({
  loadMemory: vi.fn(),
  authorizeMemory: vi.fn(),
  askMemory: vi.fn(),
  revokeMemory: vi.fn(),
}))

const view: View = {
  entries: [
    {
      id: 'entry1',
      sourceId: 'case1',
      revision: 'v1',
      group: 'group1',
      kind: 'TEST',
      subject: 'Security',
      property: 'Test intent',
      value: 'Internal case title',
      preview: 'Authored case',
      mode: 'UNKNOWN',
      status: 'PROVISIONAL',
      fresh: true,
      shareable: true,
      reason: 'Test intent only.',
      recordedAt: '2026-03-12T20:12:00.000Z',
      route: '',
      environmentId: '',
      href: '',
      predecessor: '',
    },
  ],
  messages: [{ id: 'message', text: 'Chat-only context' }],
  environments: [],
  account: 'Test account',
  binding: 'session',
  canAsk: true,
  limited: false,
}
const button = (name: string) => screen.getByRole('button', { name })

it('keeps review local and discards the single-use grant on edits and Escape', async () => {
  vi.mocked(loadMemory).mockResolvedValue(view)
  vi.mocked(authorizeMemory).mockResolvedValue({ token: '00000000-0000-4000-8000-000000000001' })
  vi.mocked(revokeMemory).mockResolvedValue(undefined)
  const user = userEvent.setup()
  const context = { projectId: 'abc', journeyId: 'journey' }
  render(<ProjectMemory context={context} />)
  await user.click(button('Project memory'))
  await screen.findByText('Internal case title')
  await user.click(button('Ask'))
  expect(screen.queryByText('Internal case title')).toBeNull()
  expect(screen.queryByText(/Chat-only context/)).toBeNull()
  expect(button('Authorize once')).toBeDisabled()
  await user.type(screen.getByLabelText('Question'), 'What is covered?')
  await user.click(button('Authorize once'))
  expect(authorizeMemory).toHaveBeenCalledWith(context, {
    binding: 'session',
    question: 'What is covered?',
    route: '',
    environmentId: '',
    ids: [],
  })
  await user.click(screen.getByRole('checkbox', { name: /Authored case/ }))
  expect(revokeMemory).toHaveBeenCalledWith(context, '00000000-0000-4000-8000-000000000001')
  expect(screen.queryByRole('button', { name: 'Send' })).toBeNull()
  await user.click(button('Authorize once'))
  expect(authorizeMemory).toHaveBeenLastCalledWith(context, expect.objectContaining({ ids: ['entry1'] }))
  await user.keyboard('{Escape}')
  await waitFor(() => expect(revokeMemory).toHaveBeenCalledTimes(2))
  expect(askMemory).not.toHaveBeenCalled()
})

it('locks a claim derived from a saved case to an unconfirmed inference', async () => {
  vi.mocked(loadMemory).mockResolvedValue(view)
  const user = userEvent.setup()
  render(<ProjectMemory context={{ projectId: 'abc' }} localOnly />)
  await user.click(button('Project memory'))
  await screen.findByText('Internal case title')
  expect(screen.queryByRole('button', { name: 'Ask' })).toBeNull()
  await user.click(button('Record'))
  await user.click(screen.getByRole('combobox', { name: 'Source' }))
  await user.click(await screen.findByRole('option', { name: /Internal case title/ }))
  expect(screen.getByRole('combobox', { name: 'Kind' })).toHaveTextContent('Inference')
  expect(screen.queryByRole('button', { name: 'Confirm assertion' })).toBeNull()
  expect(button('Save provisional')).toBeDisabled()
})
