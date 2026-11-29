import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { ServiceError } from '@/services/shared/errors'

import { GET } from './route'

const { requireProject, readProgress } = vi.hoisted(() => ({ requireProject: vi.fn(), readProgress: vi.fn() }))

vi.mock('@/lib/active-project', () => ({ requireActiveProject: requireProject }))
vi.mock('@/services/test-run/run-progress-service', () => ({ readTestRunProgress: readProgress }))

const request = new NextRequest('http://localhost/api/test-runs/run/progress?targetProjectId=project&case=checkout')
const context = { params: Promise.resolve({ runId: 'run' }) }

describe('test run progress route', () => {
  beforeEach(() => vi.resetAllMocks())

  it('passes the resolved project and selected case to the run reader', async () => {
    requireProject.mockResolvedValue({ id: 'project' })
    const progress = { status: 'RUNNING', cases: [], selected: null }
    readProgress.mockResolvedValue(progress)
    const response = await GET(request, context)
    expect(requireProject).toHaveBeenCalledWith('project')
    expect(readProgress).toHaveBeenCalledWith('run', 'project', 'checkout')
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    await expect(response.json()).resolves.toEqual(progress)
  })

  it('returns a scoped 404 when the project is unavailable', async () => {
    requireProject.mockRejectedValue(new ServiceError('private scope detail', 'VALIDATION', 400))
    const response = await GET(request, context)
    expect(response.status).toBe(404)
    expect(readProgress).not.toHaveBeenCalled()
    await expect(response.json()).resolves.toEqual({ error: 'Test run progress is unavailable.' })
  })

  it('returns a scoped 404 for a missing run', async () => {
    requireProject.mockResolvedValue({ id: 'project' })
    readProgress.mockResolvedValue(null)
    expect((await GET(request, context)).status).toBe(404)
  })
})
