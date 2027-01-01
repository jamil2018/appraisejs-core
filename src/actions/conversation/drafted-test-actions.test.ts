import { beforeEach, expect, it, vi } from 'vitest'

import { confirmDraftedTestsAction } from './drafted-test-actions'
import { ServiceError } from '@/services/shared/errors'

const { active, save, revalidate } = vi.hoisted(() => ({ active: vi.fn(), save: vi.fn(), revalidate: vi.fn() }))
vi.mock('next/cache', () => ({ revalidatePath: revalidate }))
vi.mock('@/lib/active-project', () => ({ requireActiveProjectForMutation: active }))
vi.mock('@/services/conversation/drafted-tests', () => ({ confirmDraftedTests: save }))

const order = {
  projectId: 'shop',
  conversationId: 'e9a07a96-c377-41a0-a22f-9b718fadd886',
  messageId: 'message',
  reviewHash: 'a'.repeat(64),
}

beforeEach(() => {
  vi.resetAllMocks()
  active.mockResolvedValue({ id: 'shop' })
})

it('accepts only a message and review reference in the active project', async () => {
  expect(await confirmDraftedTestsAction({ ...order, tests: [] })).toMatchObject({ success: false })
  expect(await confirmDraftedTestsAction({ ...order, projectId: 'another' })).toMatchObject({ success: false })
  expect(save).not.toHaveBeenCalled()
  expect(revalidate).not.toHaveBeenCalled()
  expect(await confirmDraftedTestsAction(order)).toEqual({ success: true })
  expect(save).toHaveBeenCalledWith(
    { targetProjectId: 'shop', conversationId: order.conversationId, messageId: order.messageId },
    order.reviewHash,
  )
  for (const route of [
    '/authoring',
    '/test-cases',
    '/modules',
    '/test-suites',
    '/conversations/' + order.conversationId,
  ])
    expect(revalidate).toHaveBeenCalledWith(route)
})

it('surfaces a stale review without reporting success or invalidating the workspace', async () => {
  save.mockRejectedValue(new ServiceError('Changed placement', 'CONFLICT'))
  expect(await confirmDraftedTestsAction(order)).toEqual({ success: false, error: 'Changed placement' })
  expect(revalidate).not.toHaveBeenCalled()
})
