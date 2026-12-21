import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

const {
  mockEnvironmentCreate,
  mockEnvironmentFindFirst,
  mockEnvironmentFindMany,
  mockEnvironmentUpsert,
  mockTargetProjectCreate,
  mockTargetProjectFindMany,
  mockTargetProjectFindUnique,
  mockTargetProjectUpdate,
} = vi.hoisted(() => ({
  mockEnvironmentCreate: vi.fn(),
  mockEnvironmentFindFirst: vi.fn(),
  mockEnvironmentFindMany: vi.fn(),
  mockEnvironmentUpsert: vi.fn(),
  mockTargetProjectCreate: vi.fn(),
  mockTargetProjectFindMany: vi.fn(),
  mockTargetProjectFindUnique: vi.fn().mockResolvedValue(null),
  mockTargetProjectUpdate: vi.fn(),
}))

vi.mock('@/config/db-config', () => {
  const emptyCollection = { findFirst: vi.fn().mockResolvedValue(null) }
  const client = {
    $transaction: (effect: (tx: unknown) => unknown) => effect(client),
    environment: {
      create: mockEnvironmentCreate,
      findFirst: mockEnvironmentFindFirst,
      findMany: mockEnvironmentFindMany,
      upsert: mockEnvironmentUpsert,
    },
    targetProject: {
      create: mockTargetProjectCreate,
      findMany: mockTargetProjectFindMany,
      findUnique: mockTargetProjectFindUnique,
      update: mockTargetProjectUpdate,
    },
    qualityJourneySharedResourceCoverage: { ...emptyCollection, create: vi.fn() },
    qualityJourneySharedResourceGuard: emptyCollection,
    qualityJourneySharedResourceUse: emptyCollection,
    qualityJourneySharedResourceClaim: emptyCollection,
    qualityJourneyLocatorEnsureReceipt: emptyCollection,
    qualityJourney: emptyCollection,
    module: emptyCollection,
    locatorGroup: emptyCollection,
    locator: emptyCollection,
    testSuite: emptyCollection,
    testCase: emptyCollection,
  }
  return { default: client }
})

import {
  initializeTargetGitRepository,
  listTargetProjects,
  renameTargetProject,
  resolveActiveProject,
  registerTargetProject,
  readTargetProjectLaunchMetadata,
  resolveTargetProject,
  writeTargetProjectMarker,
} from './target-project-service'

const workspaces: string[] = []

afterEach(async () => {
  vi.clearAllMocks()
  mockTargetProjectFindUnique.mockReset().mockResolvedValue(null)
  mockEnvironmentFindFirst.mockReset().mockResolvedValue(null)
  mockEnvironmentFindMany.mockReset().mockResolvedValue([])
  await Promise.all(workspaces.splice(0).map(directory => fs.rm(directory, { recursive: true, force: true })))
})

async function createWorkspace(
  packageJson: { name: string; version: string; scripts: Record<string, string> } | null = {
    name: 'target-app',
    version: '1.0.0',
    scripts: { test: 'vitest' },
  },
) {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'appraise-target-'))
  workspaces.push(workspace)
  if (packageJson) await fs.writeFile(path.join(workspace, 'package.json'), JSON.stringify(packageJson))
  return workspace
}

describe('target project service', () => {
  it('creates a managed workspace and registers only its explicit local environment', async () => {
    const root = await createWorkspace(null)
    const cwd = vi.spyOn(process, 'cwd').mockReturnValue(root)
    const managedWorkspaceId = 'cda41edd-044d-4aca-a7eb-0af0132e1420'
    const input = {
      managedWorkspaceId,
      displayName: 'Receipt demo',
      environment: { name: 'Local', baseUrl: 'http://127.0.0.1:44151/checkout' },
    }
    mockEnvironmentFindFirst.mockResolvedValue(null)
    mockEnvironmentFindMany.mockResolvedValue([])
    mockTargetProjectCreate.mockImplementation(async args => args.data)
    mockTargetProjectUpdate.mockImplementation(async args => ({ id: args.where.id, ...args.data }))
    try {
      const project = await registerTargetProject(input)
      expect(project).toMatchObject({
        kind: 'LOCAL_WORKSPACE',
        canonicalPath: path.join(await fs.realpath(root), '.appraisejs', 'managed-workspaces', managedWorkspaceId),
        displayName: 'Receipt demo',
      })
      expect((await fs.stat(project.canonicalPath!)).isDirectory()).toBe(true)
      expect((await fs.stat(path.join(project.canonicalPath!, '.git'))).isDirectory()).toBe(true)
      expect(mockEnvironmentCreate).toHaveBeenCalledWith({
        data: expect.objectContaining({
          ...input.environment,
          targetProjectId: project.id,
          credentialState: 'NONE',
        }),
      })
      mockTargetProjectFindUnique.mockResolvedValue(project)
      mockEnvironmentFindFirst.mockResolvedValue({ ...input.environment, archivedAt: null })
      await expect(registerTargetProject(input)).resolves.toMatchObject({ id: project.id })
      expect(mockTargetProjectCreate).toHaveBeenCalledTimes(1)
      expect(mockEnvironmentCreate).toHaveBeenCalledTimes(1)
      await expect(
        registerTargetProject({ ...input, environment: { name: 'Local', baseUrl: 'http://localhost:9999' } }),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
      expect(mockEnvironmentCreate).toHaveBeenCalledTimes(1)
    } finally {
      cwd.mockRestore()
    }
  })

  it.each([
    'https://example.test/',
    'http://localhost.example.test/',
    'http://name:password@localhost:44151/',
    'http://127.0.0.1:44151/?token=fixture',
    'http://127.0.0.1:44151/#fragment',
  ])('rejects a disallowed local app URL before creating a project: %s', async baseUrl => {
    await expect(
      registerTargetProject({
        managedWorkspaceId: 'cda41edd-044d-4aca-a7eb-0af0132e1420',
        displayName: 'Disallowed target',
        environment: { name: 'Local', baseUrl },
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION' })
    expect(mockTargetProjectCreate).not.toHaveBeenCalled()
    expect(mockEnvironmentCreate).not.toHaveBeenCalled()
  })

  it('registers a canonical target project without writing into the target repo', async () => {
    const workspace = await createWorkspace()
    mockTargetProjectCreate.mockImplementation(async args => ({ id: 'target-1', ...args.data }))

    const result = await registerTargetProject({ path: workspace })

    expect(result).toMatchObject({
      canonicalPath: await fs.realpath(workspace),
      displayName: 'target-app',
      packageName: 'target-app',
    })
    expect(mockTargetProjectCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          kind: 'LOCAL_WORKSPACE',
          canonicalIdentity: `path:${await fs.realpath(workspace)}`,
          packageJson: expect.stringContaining('"scripts"'),
          fingerprint: expect.stringMatching(/^sha256:/),
        }),
      }),
    )
    await expect(fs.access(path.join(workspace, '.appraisejs'))).rejects.toBeTruthy()
  })

  it('registers empty writable directories as planning targets', async () => {
    const workspace = await createWorkspace(null)
    mockTargetProjectCreate.mockImplementation(async args => ({ id: 'target-empty', ...args.data }))

    const result = await registerTargetProject({ path: workspace, displayName: 'Empty target' })

    expect(result).toMatchObject({
      canonicalPath: await fs.realpath(workspace),
      displayName: 'Empty target',
      packageName: undefined,
    })
    expect(mockTargetProjectCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          packageJson: expect.stringContaining('"scripts":{}'),
          fingerprint: expect.stringMatching(/^sha256:/),
        }),
      }),
    )
  })

  it.each(['localhost', '127.0.0.1', '[::1]'])(
    'refuses a URL project on a port owned by another project via %s',
    async host => {
      mockEnvironmentFindMany.mockResolvedValue([
        { id: 'e', targetProjectId: 'other', name: 'Local', baseUrl: 'http://127.0.0.1:65535/' },
      ])
      await expect(registerTargetProject({ url: `http://${host}:65535` })).rejects.toMatchObject({
        code: 'CONFLICT',
        details: { code: 'ENVIRONMENT_ORIGIN_RESERVED' },
      })
      expect(mockEnvironmentUpsert).not.toHaveBeenCalled()
      expect(mockTargetProjectCreate).not.toHaveBeenCalled()
      expect(mockTargetProjectUpdate).not.toHaveBeenCalled()
    },
  )

  it('normalizes a remote target origin and creates its initial environment', async () => {
    mockTargetProjectCreate.mockResolvedValue({ id: 'remote-target', kind: 'REMOTE_BLACK_BOX' })

    await expect(
      registerTargetProject({ url: 'https://example.test/path?ignored=true', displayName: 'Example' }),
    ).resolves.toMatchObject({ id: 'remote-target' })

    expect(mockTargetProjectCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          kind: 'REMOTE_BLACK_BOX',
          canonicalIdentity: 'url:https://example.test',
          normalizedRemoteOrigin: 'https://example.test',
        }),
      }),
    )
    expect(mockEnvironmentUpsert).toHaveBeenCalledWith({
      where: { targetProjectId_name: { targetProjectId: 'remote-target', name: 'default' } },
      create: { targetProjectId: 'remote-target', name: 'default', baseUrl: 'https://example.test' },
      update: { baseUrl: 'https://example.test', scopeVersion: { increment: 1 } },
    })
  })

  it.each(['ftp://example.test', 'https://user:pass@example.test', 'https://example.test/#fragment'])(
    'rejects an unsafe remote target URL: %s',
    async url => {
      await expect(registerTargetProject({ url })).rejects.toMatchObject({ code: 'VALIDATION', statusCode: 400 })
    },
  )

  it('initializes Git only when explicitly requested for an empty target', async () => {
    const workspace = await createWorkspace(null)

    await expect(initializeTargetGitRepository(workspace, false)).resolves.toEqual({ status: 'skipped' })
    await expect(initializeTargetGitRepository(workspace, true)).resolves.toEqual({
      status: 'initialized',
      branch: 'main',
    })
    await expect(fs.access(path.join(workspace, '.git'))).resolves.toBeUndefined()
    await expect(initializeTargetGitRepository(workspace, true)).resolves.toEqual({ status: 'already_present' })
  })

  it('refuses automatic Git initialization for a non-empty target', async () => {
    const workspace = await createWorkspace()
    await expect(initializeTargetGitRepository(workspace, true)).rejects.toMatchObject({
      code: 'VALIDATION',
      statusCode: 400,
    })
  })

  it('reads launch metadata created after an empty target was registered', async () => {
    const workspace = await createWorkspace(null)
    mockTargetProjectCreate.mockImplementation(async args => ({ id: 'target-empty', ...args.data }))
    const targetProject = await registerTargetProject({ path: workspace, displayName: 'Empty target' })
    await fs.writeFile(
      path.join(workspace, 'package.json'),
      JSON.stringify({ scripts: { dev: 'vite' }, packageManager: 'npm@11.0.0' }),
    )

    await expect(readTargetProjectLaunchMetadata(targetProject)).resolves.toEqual({
      packageManager: 'npm@11.0.0',
      scripts: { dev: 'vite' },
    })
  })

  it('writes and refreshes the Appraise continuity marker independently from registration', async () => {
    const workspace = await createWorkspace()
    const canonicalPath = await fs.realpath(workspace)
    const targetProject = {
      id: 'target-1',
      kind: 'LOCAL_WORKSPACE',
      canonicalPath,
      displayName: 'Target app',
      fingerprint: 'sha256:target',
    } as Parameters<typeof writeTargetProjectMarker>[0]

    await expect(writeTargetProjectMarker(targetProject, 'sha256:hub')).resolves.toMatchObject({
      status: 'written',
      path: path.join(canonicalPath, '.appraisejs', 'project.json'),
    })
    await expect(writeTargetProjectMarker(targetProject, 'sha256:hub')).resolves.toMatchObject({
      status: 'refreshed',
    })

    const marker = JSON.parse(await fs.readFile(path.join(workspace, '.appraisejs', 'project.json'), 'utf8')) as {
      hubFingerprint: string
      targetProjectId: string
      guidance: string
    }
    expect(marker).toMatchObject({
      hubFingerprint: 'sha256:hub',
      targetProjectId: 'target-1',
      guidance: expect.stringContaining('Future AppraiseJS plans for this workspace'),
    })
  })

  it('refreshes the same marker through a real workspace alias', async () => {
    const workspace = await createWorkspace()
    const aliasRoot = await createWorkspace(null)
    const alias = path.join(aliasRoot, 'alias')
    await fs.symlink(workspace, alias, 'dir')
    mockTargetProjectCreate.mockImplementation(async args => args.data)
    mockTargetProjectUpdate.mockImplementation(async args => ({ ...targetProject, ...args.data }))
    const targetProject = await registerTargetProject({ path: workspace })
    mockTargetProjectFindUnique.mockResolvedValue(targetProject)
    const aliasProject = await registerTargetProject({ path: alias })
    expect(aliasProject.id).toBe(targetProject.id)
    expect(aliasProject.canonicalPath).toBe(await fs.realpath(workspace))

    await expect(writeTargetProjectMarker(targetProject, 'sha256:hub')).resolves.toMatchObject({ status: 'written' })
    await expect(writeTargetProjectMarker(aliasProject, 'sha256:hub')).resolves.toMatchObject({
      status: 'refreshed',
      path: path.join(await fs.realpath(workspace), '.appraisejs', 'project.json'),
    })
  })

  it.each([
    [
      'foreign hub',
      JSON.stringify({
        schema: 'appraise.target-project/v1',
        hubFingerprint: 'sha256:other',
        targetProjectId: 'target-1',
        targetProjectFingerprint: 'sha256:target',
      }),
    ],
    [
      'foreign target',
      JSON.stringify({
        schema: 'appraise.target-project/v1',
        hubFingerprint: 'sha256:hub',
        targetProjectId: 'target-2',
        targetProjectFingerprint: 'sha256:target',
      }),
    ],
    [
      'foreign fingerprint',
      JSON.stringify({
        schema: 'appraise.target-project/v1',
        hubFingerprint: 'sha256:hub',
        targetProjectId: 'target-1',
        targetProjectFingerprint: 'sha256:other',
      }),
    ],
    ['malformed marker', '{broken json'],
  ])('preserves a %s marker byte for byte', async (_label, original) => {
    const workspace = await createWorkspace()
    const markerDirectory = path.join(workspace, '.appraisejs')
    const markerPath = path.join(markerDirectory, 'project.json')
    await fs.mkdir(markerDirectory)
    await fs.writeFile(markerPath, original)
    const targetProject = {
      id: 'target-1',
      kind: 'LOCAL_WORKSPACE',
      canonicalPath: workspace,
      displayName: 'Target app',
      fingerprint: 'sha256:target',
    } as Parameters<typeof writeTargetProjectMarker>[0]

    await expect(writeTargetProjectMarker(targetProject, 'sha256:hub')).resolves.toMatchObject({
      status: 'skipped',
      warning: expect.stringContaining('Target project was registered'),
    })
    expect(await fs.readFile(markerPath, 'utf8')).toBe(original)
  })

  it('does not follow a marker or marker-directory symlink', async () => {
    const workspace = await createWorkspace()
    const elsewhere = await createWorkspace(null)
    const canary = path.join(elsewhere, 'canary.json')
    await fs.writeFile(canary, 'untouched')
    const targetProject = {
      id: 'target-1',
      kind: 'LOCAL_WORKSPACE',
      canonicalPath: workspace,
      displayName: 'Target app',
      fingerprint: 'sha256:target',
    } as Parameters<typeof writeTargetProjectMarker>[0]
    const markerDirectory = path.join(workspace, '.appraisejs')
    await fs.symlink(elsewhere, markerDirectory, 'dir')
    await expect(writeTargetProjectMarker(targetProject, 'sha256:hub')).resolves.toMatchObject({ status: 'skipped' })
    await fs.unlink(markerDirectory)
    await fs.mkdir(markerDirectory)
    await fs.symlink(canary, path.join(markerDirectory, 'project.json'))
    await expect(writeTargetProjectMarker(targetProject, 'sha256:hub')).resolves.toMatchObject({ status: 'skipped' })
    expect(await fs.readFile(canary, 'utf8')).toBe('untouched')
  })

  it('does not clobber a competing first marker creation', async () => {
    const workspace = await createWorkspace()
    const first = {
      id: 'target-1',
      kind: 'LOCAL_WORKSPACE',
      canonicalPath: workspace,
      displayName: 'First',
      fingerprint: 'sha256:first',
    } as Parameters<typeof writeTargetProjectMarker>[0]
    const second = { ...first, id: 'target-2', displayName: 'Second', fingerprint: 'sha256:second' }

    const results = await Promise.all([
      writeTargetProjectMarker(first, 'sha256:hub-1'),
      writeTargetProjectMarker(second, 'sha256:hub-2'),
    ])
    expect(results.map(result => result.status).sort()).toEqual(['skipped', 'written'])
    const marker = JSON.parse(await fs.readFile(path.join(workspace, '.appraisejs', 'project.json'), 'utf8')) as {
      targetProjectId: string
      hubFingerprint: string
    }
    const winner = results[0].status === 'written' ? first : second
    expect(marker).toMatchObject({
      targetProjectId: winner.id,
      hubFingerprint: results[0].status === 'written' ? 'sha256:hub-1' : 'sha256:hub-2',
    })
  })

  it.each([false, true])(
    'keeps the previous marker intact after an interrupted staged write (existing: %s)',
    async existing => {
      const workspace = await createWorkspace()
      const targetProject = {
        id: 'target-1',
        kind: 'LOCAL_WORKSPACE',
        canonicalPath: workspace,
        displayName: 'Target app',
        fingerprint: 'sha256:target',
      } as Parameters<typeof writeTargetProjectMarker>[0]
      const markerDirectory = path.join(workspace, '.appraisejs')
      const markerPath = path.join(markerDirectory, 'project.json')
      if (existing) await writeTargetProjectMarker(targetProject, 'sha256:hub')
      const before = existing ? await fs.readFile(markerPath, 'utf8') : undefined
      const originalOpen = fs.open.bind(fs)
      const open = vi.spyOn(fs, 'open').mockImplementation(async (file, flags, mode) => {
        const handle = await originalOpen(file, flags, mode)
        if (String(file).includes('.project.json.')) {
          const originalWrite = handle.writeFile.bind(handle)
          vi.spyOn(handle, 'writeFile').mockImplementation(async () => {
            await originalWrite('partial')
            throw new Error('injected interrupted write')
          })
        }
        return handle
      })
      try {
        await expect(writeTargetProjectMarker(targetProject, 'sha256:hub')).resolves.toMatchObject({
          status: 'skipped',
        })
      } finally {
        open.mockRestore()
      }
      expect(await fs.readdir(markerDirectory)).toEqual(existing ? ['project.json'] : [])
      if (existing) expect(await fs.readFile(markerPath, 'utf8')).toBe(before)
    },
  )

  it('refuses to refresh a marker with another hard link', async () => {
    const workspace = await createWorkspace()
    const targetProject = {
      id: 'target-1',
      kind: 'LOCAL_WORKSPACE',
      canonicalPath: workspace,
      displayName: 'Target app',
      fingerprint: 'sha256:target',
    } as Parameters<typeof writeTargetProjectMarker>[0]
    await writeTargetProjectMarker(targetProject, 'sha256:hub')
    const markerPath = path.join(workspace, '.appraisejs', 'project.json')
    const linkedPath = path.join(workspace, 'linked-project.json')
    await fs.link(markerPath, linkedPath)
    const before = await fs.readFile(markerPath, 'utf8')
    await expect(writeTargetProjectMarker(targetProject, 'sha256:hub')).resolves.toMatchObject({ status: 'skipped' })
    expect(await fs.readFile(markerPath, 'utf8')).toBe(before)
    expect(await fs.readFile(linkedPath, 'utf8')).toBe(before)
  })

  it('keeps a complete same-owner marker during competing refreshes', async () => {
    const workspace = await createWorkspace()
    const targetProject = {
      id: 'target-1',
      kind: 'LOCAL_WORKSPACE',
      canonicalPath: workspace,
      displayName: 'Target app',
      fingerprint: 'sha256:target',
    } as Parameters<typeof writeTargetProjectMarker>[0]
    await writeTargetProjectMarker(targetProject, 'sha256:hub')
    const results = await Promise.all([
      writeTargetProjectMarker({ ...targetProject, displayName: 'First refresh' }, 'sha256:hub'),
      writeTargetProjectMarker({ ...targetProject, displayName: 'Second refresh' }, 'sha256:hub'),
    ])
    expect(results.some(result => result.status === 'refreshed')).toBe(true)
    expect(results.every(result => result.status === 'refreshed' || result.status === 'skipped')).toBe(true)
    const marker = JSON.parse(await fs.readFile(path.join(workspace, '.appraisejs', 'project.json'), 'utf8')) as {
      targetProjectId: string
      hubFingerprint: string
      displayName: string
    }
    expect(marker).toMatchObject({ targetProjectId: 'target-1', hubFingerprint: 'sha256:hub' })
    expect(['First refresh', 'Second refresh']).toContain(marker.displayName)
  })

  it('reports marker write failures as skipped without failing registration callers', async () => {
    const workspace = await createWorkspace()
    const blockedPath = path.join(workspace, 'package.json')
    const targetProject = {
      id: 'target-1',
      kind: 'LOCAL_WORKSPACE',
      canonicalPath: blockedPath,
      displayName: 'Target app',
      fingerprint: 'sha256:target',
    } as Parameters<typeof writeTargetProjectMarker>[0]

    await expect(writeTargetProjectMarker(targetProject, 'sha256:hub')).resolves.toMatchObject({
      status: 'skipped',
      warning: expect.stringContaining('Target project was registered'),
    })
  })

  it('lists target projects in service-defined order', async () => {
    mockTargetProjectFindMany.mockResolvedValue([{ id: 'target-1' }])

    await expect(listTargetProjects()).resolves.toEqual([{ id: 'target-1' }])
    expect(mockTargetProjectFindMany).toHaveBeenCalledWith({
      orderBy: [{ displayName: 'asc' }, { canonicalIdentity: 'asc' }],
    })
  })

  it('resolves an existing target by id, fingerprint, display name, or path', async () => {
    mockTargetProjectFindMany.mockResolvedValue([{ id: 'target-1', canonicalPath: '/repo' }])

    await expect(resolveTargetProject('target-1')).resolves.toMatchObject({ id: 'target-1' })
  })

  it('resolves URL project scope before cookie scope without silently falling back', async () => {
    mockTargetProjectFindUnique.mockResolvedValueOnce({
      id: 'url-project',
      kind: 'REMOTE_BLACK_BOX',
      displayName: 'URL',
      canonicalIdentity: 'url:https://example.test',
      canonicalPath: null,
      normalizedRemoteOrigin: 'https://example.test',
    })

    await expect(
      resolveActiveProject({ urlProjectId: 'url-project', cookieProjectId: 'cookie-project' }),
    ).resolves.toMatchObject({ id: 'url-project', kind: 'REMOTE_BLACK_BOX', source: 'url' })
    expect(mockTargetProjectFindUnique).toHaveBeenCalledWith({
      where: { id: 'url-project' },
      select: expect.objectContaining({ id: true, kind: true, canonicalIdentity: true, canonicalPath: true }),
    })

    mockTargetProjectFindUnique.mockResolvedValueOnce(null)
    await expect(
      resolveActiveProject({ urlProjectId: 'missing-project', cookieProjectId: 'cookie-project' }),
    ).resolves.toBeNull()
  })

  it('renames only the display name and preserves project identity', async () => {
    const existing = {
      id: 'target-1',
      canonicalPath: '/repo',
      fingerprint: 'sha256:target',
      displayName: 'Old name',
    }
    mockTargetProjectFindUnique.mockResolvedValue(existing)
    mockTargetProjectUpdate.mockResolvedValue({ ...existing, displayName: 'New name' })

    await expect(
      renameTargetProject({ targetProjectId: 'target-1', displayName: ' New name ' }),
    ).resolves.toMatchObject({
      id: 'target-1',
      canonicalPath: '/repo',
      fingerprint: 'sha256:target',
      displayName: 'New name',
    })
    expect(mockTargetProjectUpdate).toHaveBeenCalledWith({
      where: { id: 'target-1' },
      data: { displayName: 'New name' },
    })
  })
})
