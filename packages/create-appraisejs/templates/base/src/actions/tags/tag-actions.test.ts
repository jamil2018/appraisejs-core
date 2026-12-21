import { expect, it, vi } from 'vitest'
import { ServiceError } from '@/services/shared/errors'

const mocks = vi.hoisted(() => ({ update: vi.fn(), project: vi.fn(), revalidate: vi.fn() }))
vi.mock('@/services/tag/tag-service', () => ({ updateTag: mocks.update }))
vi.mock('@/lib/active-project', () => ({ requireActiveProjectForMutation: mocks.project }))
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidate }))

import { updateTagAction } from './tag-actions'

it('only the explicit versioned UI save selects the manual tag path', async () => {
  vi.resetAllMocks()
  mocks.project.mockResolvedValue({ id: 'project-a' })
  mocks.update.mockResolvedValue({ id: 'tag-a', name: 'Renamed', tagExpression: '@smoke' })
  const value = { name: 'Renamed', tagExpression: '@smoke' }
  await expect(updateTagAction(null, value, 'tag-a', '2026-01-01T00:00:00.000Z')).resolves.toMatchObject({
    status: 200,
    success: true,
  })
  expect(mocks.update).toHaveBeenCalledExactlyOnceWith('tag-a', value, 'project-a', '2026-01-01T00:00:00.000Z', true)
  expect(mocks.revalidate).toHaveBeenCalledExactlyOnceWith('/tags')
  mocks.update.mockRejectedValueOnce(new ServiceError('Guard refused', 'CONFLICT', 409))
  await expect(updateTagAction(null, value, 'tag-a', '2026-01-01T00:00:00.000Z')).resolves.toMatchObject({
    status: 409,
    success: false,
  })
  expect(mocks.revalidate).toHaveBeenCalledTimes(1)
})
