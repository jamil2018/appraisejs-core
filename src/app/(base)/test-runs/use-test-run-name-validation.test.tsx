/** @vitest-environment jsdom */
import { renderHook, cleanup } from '@testing-library/react'
import { vi, it, expect, afterEach } from 'vitest'
import { useTestRunNameValidation } from './use-test-run-name-validation'
const check = vi.hoisted(() => vi.fn())
vi.mock('@/actions/test-run/test-run-actions', () => ({ checkTestRunNameUniqueAction: check }))
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  check.mockReset()
})
it('settles both superseded and latest validations rather than disabling Run forever', async () => {
  vi.useFakeTimers()
  check.mockResolvedValue({ status: 200, data: { isUnique: false } })
  const { result, unmount } = renderHook(() => useTestRunNameValidation())
  const old = result.current.debouncedNameValidation('Old')
  const current = result.current.debouncedNameValidation('Current')
  await expect(old).resolves.toEqual({ isValid: true })
  await vi.advanceTimersByTimeAsync(500)
  await expect(current).resolves.toMatchObject({ isValid: false })
  expect(check).toHaveBeenCalledTimes(1)
  expect(check).toHaveBeenCalledWith('Current', undefined)
  const pending = result.current.debouncedNameValidation('Pending')
  unmount()
  await expect(pending).resolves.toEqual({ isValid: true })
})
