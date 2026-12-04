import { expect, it, vi } from 'vitest'
import { createReviewedSuiteAction } from './reviewed-suite-action'

const mocks = vi.hoisted(() => ({ activeProject: vi.fn(), confirmSuiteOffer: vi.fn(), revalidatePath: vi.fn() }))
vi.mock('@/lib/active-project', () => ({ requireActiveProjectForMutation: mocks.activeProject }))
vi.mock('@/services/conversation/suite-creation', () => ({ confirmSuiteOffer: mocks.confirmSuiteOffer }))
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }))

it('resolves the active project before accepting the saved form scope', async () => {
  mocks.activeProject.mockResolvedValue({ id: 'active' })
  const input = { name: 'Checkout', moduleId: 'module-1' }
  const scope = { targetProjectId: 'other', conversationId: 'chat', messageId: 'offer' }
  expect(await createReviewedSuiteAction(scope, undefined, input)).toMatchObject({ status: 409 })
  expect(mocks.activeProject).toHaveBeenCalledWith()
  expect(mocks.confirmSuiteOffer).not.toHaveBeenCalled()
  const activeScope = { ...scope, targetProjectId: 'active' }
  expect(await createReviewedSuiteAction(activeScope, undefined, input)).toMatchObject({ status: 200 })
  expect(mocks.confirmSuiteOffer).toHaveBeenCalledWith(activeScope, input)
  expect(mocks.revalidatePath).toHaveBeenCalledWith('/conversations/chat')
})
