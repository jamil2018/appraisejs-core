import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  cookies: vi.fn(),
  deriveCoordinatorProjectIdentity: vi.fn(),
  registerTargetProject: vi.fn(),
  revalidatePath: vi.fn(),
  writeTargetProjectMarker: vi.fn(),
}))

vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }))
vi.mock('next/headers', () => ({ cookies: mocks.cookies }))
vi.mock('@/lib/coordinator-api/project-identity', () => ({
  deriveCoordinatorProjectIdentity: mocks.deriveCoordinatorProjectIdentity,
}))
vi.mock('@/services/target-project/target-project-service', () => ({
  registerTargetProject: mocks.registerTargetProject,
  writeTargetProjectMarker: mocks.writeTargetProjectMarker,
}))

import { registerTargetProjectAction } from './target-project-actions'

const cookieStore = { set: vi.fn() }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.cookies.mockResolvedValue(cookieStore)
  mocks.deriveCoordinatorProjectIdentity.mockResolvedValue({
    canonicalProjectPath: '/appraisejs',
    projectFingerprint: 'sha256:hub',
  })
  mocks.registerTargetProject.mockResolvedValue({
    id: '00000000-0000-4000-8000-000000000001',
    kind: 'LOCAL_WORKSPACE',
    canonicalPath: '/target-project',
  })
  mocks.writeTargetProjectMarker.mockResolvedValue({
    status: 'written',
    path: '/target-project/.appraisejs/project.json',
  })
})

describe('target-project actions', () => {
  it('explains read-only storage when registering a project', async () => {
    mocks.registerTargetProject.mockRejectedValueOnce(new Error('SqliteError: attempt to write a readonly database'))
    await expect(registerTargetProjectAction({ url: 'http://127.0.0.1:44545' })).resolves.toEqual({
      status: 500,
      success: false,
      message:
        'Project registration failed: The Appraise database is read-only. Check that the database file and its folder are writable, then try again.',
    })
    expect(cookieStore.set).not.toHaveBeenCalled()
  })

  it('delegates managed workspace setup and selects the resulting project without requiring a path', async () => {
    const input = {
      managedWorkspaceId: 'cda41edd-044d-4aca-a7eb-0af0132e1420',
      displayName: 'Receipt demo',
      environment: { name: 'Local', baseUrl: 'http://127.0.0.1:44151/checkout' },
    }
    await expect(registerTargetProjectAction(input)).resolves.toMatchObject({
      status: 200,
      success: true,
      data: { targetProjectId: '00000000-0000-4000-8000-000000000001' },
    })
    expect(mocks.registerTargetProject).toHaveBeenCalledWith(input)
    expect(cookieStore.set).toHaveBeenCalledWith(
      'appraise-active-project',
      '00000000-0000-4000-8000-000000000001',
      expect.objectContaining({ httpOnly: true, sameSite: 'lax', path: '/' }),
    )
  })

  it('uses the hub identity to bind a registered target marker', async () => {
    await expect(
      registerTargetProjectAction({
        managedWorkspaceId: 'cda41edd-044d-4aca-a7eb-0af0132e1420',
        displayName: 'Target Project',
      }),
    ).resolves.toMatchObject({ status: 200, success: true })

    expect(mocks.deriveCoordinatorProjectIdentity).toHaveBeenCalledWith(process.cwd())
    expect(mocks.writeTargetProjectMarker).toHaveBeenCalledWith(
      expect.objectContaining({ canonicalPath: '/target-project' }),
      'sha256:hub',
    )
  })
  it('rejects a submitted filesystem path before provisioning or selecting a project', async () => {
    await expect(registerTargetProjectAction({ path: '/fixture', initializeGit: true })).resolves.toMatchObject({
      status: 400,
      success: false,
    })
    expect(mocks.registerTargetProject).not.toHaveBeenCalled()
    expect(cookieStore.set).not.toHaveBeenCalled()
  })

  it('rejects an unsupported framework before provisioning or selecting a project', async () => {
    await expect(
      registerTargetProjectAction({
        url: 'http://127.0.0.1:44151',
        automationFramework: 'SELENIUM',
      }),
    ).resolves.toMatchObject({ status: 400, success: false, message: expect.stringContaining('Playwright') })
    expect(mocks.registerTargetProject).not.toHaveBeenCalled()
    expect(cookieStore.set).not.toHaveBeenCalled()
  })

  it('registers a remote URL and selects it without writing a workspace marker', async () => {
    const input = { url: 'https://registration-fixture.test/landing' }
    mocks.registerTargetProject.mockResolvedValueOnce({ id: 'remote', kind: 'REMOTE_BLACK_BOX' })
    await expect(registerTargetProjectAction(input)).resolves.toMatchObject({
      status: 200,
      success: true,
      data: { targetProjectId: 'remote', marker: { status: 'skipped' } },
    })
    expect(mocks.registerTargetProject).toHaveBeenCalledWith(input)
    expect(mocks.writeTargetProjectMarker).not.toHaveBeenCalled()
    expect(cookieStore.set).toHaveBeenCalledWith('appraise-active-project', 'remote', expect.any(Object))
  })
})
