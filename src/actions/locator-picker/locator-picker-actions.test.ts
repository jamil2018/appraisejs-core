import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
}))

vi.mock('@/lib/locator-picker/session-manager', () => ({
  locatorPickerSessionManager: {
    startSession: vi.fn(),
    getSession: vi.fn(),
    closeSession: vi.fn(),
    markReadyAfterSave: vi.fn().mockResolvedValue(undefined),
  },
}))

vi.mock('@/services/locator/locator-service', () => ({
  savePickedLocatorFromRequest: vi.fn(),
}))

vi.mock('@/lib/active-project', () => ({
  requireActiveProjectForMutation: vi.fn().mockResolvedValue({ id: 'project-1' }),
}))

import { ServiceError } from '@/services/shared/errors'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import { revalidatePath } from 'next/cache'
import { locatorPickerSessionManager } from '@/lib/locator-picker/session-manager'
import { savePickedLocatorFromRequest } from '@/services/locator/locator-service'
import {
  closeLocatorPickerSessionAction,
  getLocatorPickerSessionAction,
  savePickedLocatorAction,
  startLocatorPickerSessionAction,
} from './locator-picker-actions'

describe('project-scoped picker actions', () => {
  beforeEach(() => vi.clearAllMocks())

  it('rejects empty launch inputs before creating a session', async () => {
    await expect(startLocatorPickerSessionAction({ url: '   ' })).resolves.toMatchObject({
      status: 400,
      success: false,
    })
    expect(locatorPickerSessionManager.startSession).not.toHaveBeenCalled()
  })

  it('preserves stale project refusals across all picker actions', async () => {
    const stale = new ServiceError('Project changed.', 'CONFLICT', 409)
    const calls = [
      () => startLocatorPickerSessionAction({ url: 'http://127.0.0.1/' }),
      () => getLocatorPickerSessionAction('stale'),
      () => closeLocatorPickerSessionAction('stale'),
      () =>
        savePickedLocatorAction({
          locatorName: 'Next',
          selector: 'button',
          resolutionMode: 'existing',
          existingLocatorGroupId: 'group-1',
        }),
    ]
    for (const call of calls) {
      vi.mocked(requireActiveProjectForMutation).mockRejectedValueOnce(stale)
      await expect(call()).resolves.toMatchObject({ status: 409, success: false, error: 'Project changed.' })
    }
    expect(locatorPickerSessionManager.startSession).not.toHaveBeenCalled()
    expect(locatorPickerSessionManager.closeSession).not.toHaveBeenCalled()
    expect(savePickedLocatorFromRequest).not.toHaveBeenCalled()
  })

  it('passes the trusted project to session launch and refuses an environment from another project', async () => {
    vi.mocked(locatorPickerSessionManager.startSession).mockRejectedValueOnce(
      new Error('Choose an environment or provide a URL before launching Chromium.'),
    )

    const result = await startLocatorPickerSessionAction({ environmentId: 'foreign-env' })

    expect(locatorPickerSessionManager.startSession).toHaveBeenCalledWith({ environmentId: 'foreign-env' }, 'project-1')
    expect(result.success).toBe(false)
  })

  it('does not reveal a picker session owned by another project', async () => {
    vi.mocked(locatorPickerSessionManager.getSession).mockResolvedValueOnce(null)

    const result = await getLocatorPickerSessionAction('foreign-session')

    expect(locatorPickerSessionManager.getSession).toHaveBeenCalledWith('foreign-session', 'project-1')
    expect(result).toMatchObject({ status: 404, success: false })
  })

  it('cannot cancel a picker session from another project', async () => {
    vi.mocked(locatorPickerSessionManager.closeSession).mockResolvedValueOnce(null)

    const result = await closeLocatorPickerSessionAction('foreign-session')

    expect(locatorPickerSessionManager.closeSession).toHaveBeenCalledWith('foreign-session', 'project-1')
    expect(result).toMatchObject({ status: 404, success: false })
  })
})

describe('savePickedLocatorAction', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('returns a validation envelope without invalidating pages when the save input is rejected', async () => {
    vi.mocked(savePickedLocatorFromRequest).mockResolvedValueOnce({
      kind: 'error',
      status: 400,
      message: 'Enter a locator name, selector and valid group selection.',
    })
    const result = await savePickedLocatorAction({
      locatorName: '   ',
      selector: '   ',
      resolutionMode: 'existing',
      existingLocatorGroupId: 'group-1',
    })
    expect(result).toMatchObject({ status: 400, success: false })
    expect(revalidatePath).not.toHaveBeenCalled()
  })

  it('revalidates locator pages after a successful update', async () => {
    vi.mocked(savePickedLocatorFromRequest).mockResolvedValue({
      kind: 'success',
      locatorId: 'loc-1',
      locatorName: 'submit',
      locatorGroupId: 'group-1',
      locatorGroupName: 'Checkout',
      selector: '[data-testid="submit"]',
      route: '/checkout',
      moduleId: 'module-1',
      message: 'Locator updated successfully.',
      wasUpdate: true,
    })

    const result = await savePickedLocatorAction({
      sessionId: 'session-1',
      locatorId: 'loc-1',
      locatorName: 'submit',
      selector: '[data-testid="submit"]',
      resolutionMode: 'existing',
      existingLocatorGroupId: 'group-1',
    })

    expect(result).toEqual({
      status: 200,
      success: true,
      data: {
        locatorId: 'loc-1',
        locatorName: 'submit',
        locatorGroupId: 'group-1',
        locatorGroupName: 'Checkout',
        selector: '[data-testid="submit"]',
        route: '/checkout',
        moduleId: 'module-1',
      },
      message: 'Locator updated successfully.',
    })
    expect(revalidatePath).toHaveBeenCalledWith('/locators')
    expect(revalidatePath).toHaveBeenCalledWith('/locator-groups')
    expect(revalidatePath).toHaveBeenCalledWith('/locators/create')
    expect(revalidatePath).toHaveBeenCalledWith('/locators/modify/loc-1')
  })

  it('marks the session ready again when saving throws', async () => {
    vi.mocked(savePickedLocatorFromRequest).mockRejectedValue(new Error('disk full'))

    const result = await savePickedLocatorAction({
      sessionId: 'session-9',
      locatorName: 'submit',
      selector: '[data-testid="submit"]',
      resolutionMode: 'existing',
      existingLocatorGroupId: 'group-1',
    })

    expect(locatorPickerSessionManager.markReadyAfterSave).toHaveBeenCalledWith('session-9', 'project-1')
    expect(result).toEqual({
      status: 500,
      success: false,
      error: 'disk full',
    })
  })
})
