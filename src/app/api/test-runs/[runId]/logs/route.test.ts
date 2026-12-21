import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { TestRunStatus } from '@prisma/client'
import { ServiceError } from '@/services/shared/errors'

const { mockTestRunFindUnique, mockGetTestRunLogsService, mockGetTestRunLogTailService } = vi.hoisted(() => ({
  mockTestRunFindUnique: vi.fn(),
  mockGetTestRunLogsService: vi.fn(),
  mockGetTestRunLogTailService: vi.fn(),
}))

vi.mock('@/config/db-config', () => ({
  default: {
    testRun: {
      findUnique: mockTestRunFindUnique,
      findFirst: mockTestRunFindUnique,
    },
  },
}))

vi.mock('@/services/test-run/test-run-service', () => ({
  getTestRunLogsService: mockGetTestRunLogsService,
  getTestRunLogTailService: mockGetTestRunLogTailService,
}))

vi.mock('@/lib/test-run/process-manager', () => ({
  processManager: {
    get: vi.fn(),
    size: vi.fn(() => 0),
    getAllTestRunIds: vi.fn(() => []),
  },
}))

vi.mock('@/lib/process/task-spawner', () => ({
  taskSpawner: {
    on: vi.fn(),
    off: vi.fn(),
  },
}))

import { GET } from './route'

const logs = [
  { type: 'stdout', message: 'start', timestamp: new Date('2026-01-01T00:00:00.000Z') },
  { type: 'stdout', message: 'middle', timestamp: new Date('2026-01-01T00:00:01.000Z') },
  { type: 'stderr', message: 'Error: failed step', timestamp: new Date('2026-01-01T00:00:02.000Z') },
  { type: 'stdout', message: 'after', timestamp: new Date('2026-01-01T00:00:03.000Z') },
]

describe('test run logs route', () => {
  beforeEach(() => {
    mockTestRunFindUnique.mockReset()
    mockGetTestRunLogsService.mockReset()
    mockTestRunFindUnique.mockResolvedValue({ id: 'db-1', status: TestRunStatus.COMPLETED })
    mockGetTestRunLogsService.mockResolvedValue(logs)
    mockGetTestRunLogTailService.mockResolvedValue({
      logs,
      truncated: false,
      startOffset: 0,
      endOffset: logs.length,
      partialStart: false,
    })
  })

  it.each([TestRunStatus.COMPLETED, TestRunStatus.CANCELLED])(
    'signals saved logs when %s wins the stream race',
    async status => {
      mockTestRunFindUnique.mockResolvedValue({ id: 'db-1', status })
      const request = new NextRequest('http://localhost/api/test-runs/run-1/logs?targetProjectId=project-1', {
        headers: { Accept: 'text/event-stream' },
      })
      const response = await GET(request, { params: Promise.resolve({ runId: 'run-1' }) })
      expect(response!.headers.get('content-type')).toBe('text/event-stream')
      expect(await response!.text()).toBe('event: archived\ndata: {}\n\n')
      expect(mockGetTestRunLogsService).not.toHaveBeenCalled()
    },
  )

  it('uses the explicitly selected project when a different project cookie is present', async () => {
    const projects = new Map([
      ['run-a:project-a', { id: 'db-a', status: TestRunStatus.COMPLETED }],
      ['run-b:project-b', { id: 'db-b', status: TestRunStatus.COMPLETED }],
    ])
    mockTestRunFindUnique.mockImplementation(
      async ({ where }: { where: { runId: string; targetProjectId: string } }) =>
        projects.get(`${where.runId}:${where.targetProjectId}`) ?? null,
    )
    const selected = await GET(
      new NextRequest('http://localhost/api/test-runs/run-b/logs?targetProjectId=project-b', {
        headers: { Accept: 'text/event-stream', Cookie: 'appraise-active-project=project-a' },
      }),
      { params: Promise.resolve({ runId: 'run-b' }) },
    )
    expect(selected.status).toBe(200)
    await expect(selected.text()).resolves.toBe('event: archived\ndata: {}\n\n')
    expect(mockTestRunFindUnique).toHaveBeenCalledWith({
      where: { runId: 'run-b', targetProjectId: 'project-b' },
      select: { id: true, status: true },
    })
    const cookieFallback = await GET(
      new NextRequest('http://localhost/api/test-runs/run-a/logs', {
        headers: { Accept: 'text/event-stream', Cookie: 'appraise-active-project=project-a' },
      }),
      { params: Promise.resolve({ runId: 'run-a' }) },
    )
    expect(cookieFallback.status).toBe(200)
    await expect(cookieFallback.text()).resolves.toBe('event: archived\ndata: {}\n\n')
    const wrong = await GET(
      new NextRequest('http://localhost/api/test-runs/run-b/logs?targetProjectId=project-a', {
        headers: { Accept: 'text/event-stream', Cookie: 'appraise-active-project=project-a' },
      }),
      { params: Promise.resolve({ runId: 'run-b' }) },
    )
    expect(wrong.status).toBe(404)
    await wrong.body?.cancel()
  })

  it('does not throw when a missing-run SSE response is cancelled before its close timer', async () => {
    vi.useFakeTimers()
    try {
      mockTestRunFindUnique.mockResolvedValue(null)
      const response = await GET(
        new NextRequest('http://localhost/api/test-runs/missing/logs?targetProjectId=project-a', {
          headers: { Accept: 'text/event-stream' },
        }),
        { params: Promise.resolve({ runId: 'missing' }) },
      )
      expect(response.status).toBe(404)
      await response.body?.cancel()
      await vi.advanceTimersByTimeAsync(100)
    } finally {
      vi.useRealTimers()
    }
  })

  it('returns only stderr entries for errorsOnly mode', async () => {
    const response = await GET(
      new NextRequest('http://localhost/api/test-runs/run-1/logs?targetProjectId=project-1&mode=errorsOnly'),
      {
        params: Promise.resolve({ runId: 'run-1' }),
      },
    )

    const body = await response!.json()
    expect(body.mode).toBe('errorsOnly')
    expect(body.totalLogEntries).toBe(4)
    expect(body.logs).toEqual([expect.objectContaining({ type: 'stderr', message: 'Error: failed step' })])
  })

  it('returns a bounded tail for tail mode', async () => {
    const response = await GET(
      new NextRequest('http://localhost/api/test-runs/run-1/logs?targetProjectId=project-1&mode=tail&limit=2'),
      {
        params: Promise.resolve({ runId: 'run-1' }),
      },
    )

    const body = await response!.json()
    expect(body.logs.map((log: { message: string }) => log.message)).toEqual(['Error: failed step', 'after'])
  })

  it('returns text around the first failure for aroundFailure mode', async () => {
    const response = await GET(
      new NextRequest(
        'http://localhost/api/test-runs/run-1/logs?targetProjectId=project-1&mode=aroundFailure&limit=3&format=text',
      ),
      { params: Promise.resolve({ runId: 'run-1' }) },
    )

    await expect(response!.text()).resolves.toContain('[stderr] Error: failed step')
  })

  it('returns bounded missing and integrity envelopes for absent stored artifacts', async () => {
    mockGetTestRunLogsService.mockRejectedValueOnce(new ServiceError('private missing path', 'NOT_FOUND', 404))
    const missing = await GET(new NextRequest('http://localhost/api/test-runs/run-1/logs?targetProjectId=project-1'), {
      params: Promise.resolve({ runId: 'run-1' }),
    })
    expect(missing!.status).toBe(404)
    await expect(missing!.json()).resolves.toEqual({
      error: 'Test run logs not found.',
      code: 'NOT_FOUND',
      runId: 'run-1',
    })

    mockGetTestRunLogsService.mockRejectedValueOnce(new ServiceError('private corrupt path', 'CONFLICT', 409))
    const conflict = await GET(new NextRequest('http://localhost/api/test-runs/run-1/logs?targetProjectId=project-1'), {
      params: Promise.resolve({ runId: 'run-1' }),
    })
    expect(conflict!.status).toBe(409)
    expect(JSON.stringify(await conflict!.json())).not.toContain('private corrupt path')
  })
})
