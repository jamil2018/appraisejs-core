import ZipStream from 'zip-stream'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ServiceError } from '@/services/shared/errors'
import { NextRequest } from 'next/server'

const { mockFindFirst, mockReadBytes, mockReadNative } = vi.hoisted(() => ({
  mockFindFirst: vi.fn(),
  mockReadBytes: vi.fn(),
  mockReadNative: vi.fn(),
}))

vi.mock('@/config/db-config', () => ({ default: { testRun: { findFirst: mockFindFirst } } }))
vi.mock('@/services/test-run/test-run-artifact-access-service', () => ({
  TestRunArtifactAccessService: class {
    readBytes = mockReadBytes
    readNativeSource = mockReadNative
  },
}))
import { GET } from './route'

describe('test run download route', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(ZipStream.prototype, 'entry')
  })

  it('returns 404 when the test run does not exist', async () => {
    mockFindFirst.mockResolvedValue(null)
    const response = await GET(new NextRequest('http://localhost/api/test-runs/run-1/download?targetProjectId=p1'), {
      params: Promise.resolve({ runId: 'run-1' }),
    })
    expect(response.status).toBe(404)
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
  })

  it('uses the explicit report project after another project becomes active', async () => {
    mockFindFirst.mockResolvedValue(null)
    const request = new NextRequest('http://localhost/api/test-runs/run-1/download?targetProjectId=p1', {
      headers: { cookie: 'appraise-active-project=p2' },
    })
    const response = await GET(request, { params: Promise.resolve({ runId: 'run-1' }) })
    expect(response.status).toBe(404)
    expect(mockFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { runId: 'run-1', targetProjectId: 'p1' } }),
    )
  })

  it('archives only capsule artifacts scoped to the run project', async () => {
    mockFindFirst.mockResolvedValue({
      runId: 'run-1',
      targetProjectId: 'p1',
      testCases: [{ id: 'trtc-1', testCaseId: 'case-1', tracePath: 'traces/one.zip' }],
    })
    mockReadBytes.mockResolvedValue({ bytes: Buffer.from('artifact') })
    const response = await GET(new NextRequest('http://localhost/api/test-runs/run-1/download?targetProjectId=p1'), {
      params: Promise.resolve({ runId: 'run-1' }),
    })
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(Buffer.from(await response.arrayBuffer()).subarray(0, 4)).toEqual(Buffer.from('PK\x03\x04'))
    expect(vi.mocked(ZipStream.prototype.entry).mock.calls.map(([, entry]) => entry?.name)).toEqual([
      'cucumber.json',
      'logs/cucumber.log',
      'traces/case-1.zip',
    ])
    expect(mockReadBytes).toHaveBeenLastCalledWith({
      runId: 'run-1',
      kind: 'trace',
      testCaseId: 'trtc-1',
      storedPath: 'traces/one.zip',
      expectedTargetProjectId: 'p1',
    })
  })

  it('keeps the report and log when the receipt withholds a trace with a stored path', async () => {
    mockFindFirst.mockResolvedValue({
      runId: 'run-1',
      targetProjectId: 'p1',
      testCases: [{ id: 'trtc-1', testCaseId: 'case-1', tracePath: 'traces/one.zip' }],
    })
    mockReadBytes.mockImplementation(async ({ kind }) => {
      if (kind === 'trace')
        throw new ServiceError('Artifact not found.', 'NOT_FOUND', 404, { withheldReason: 'sensitive-edit-input' })
      return { bytes: Buffer.from(kind) }
    })
    const response = await GET(new NextRequest('http://localhost/api/test-runs/run-1/download?targetProjectId=p1'), {
      params: Promise.resolve({ runId: 'run-1' }),
    })
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(Buffer.from(await response.arrayBuffer()).subarray(0, 4)).toEqual(Buffer.from('PK\x03\x04'))
    expect(vi.mocked(ZipStream.prototype.entry).mock.calls.map(([, entry]) => entry?.name)).toEqual([
      'cucumber.json',
      'logs/cucumber.log',
    ])
  })

  it.each(['empty', 'missing'])('marks an %s report without altering saved output', async mode => {
    mockFindFirst.mockResolvedValue({ runId: 'run-1', targetProjectId: 'p1', testCases: [] })
    mockReadBytes.mockImplementation(async ({ kind }) => {
      if (kind === 'report' && mode === 'missing') throw new ServiceError('Missing', 'NOT_FOUND', 404)
      return { bytes: Buffer.from(kind === 'report' ? '' : 'fixture log') }
    })
    const response = await GET(new NextRequest('http://localhost/api/test-runs/run-1/download?targetProjectId=p1'), {
      params: Promise.resolve({ runId: 'run-1' }),
    })
    expect(response.status).toBe(200)
    const entries = vi.mocked(ZipStream.prototype.entry).mock.calls.map(([, entry]) => entry?.name)
    expect(entries).toEqual([
      ...(mode === 'empty' ? ['cucumber.json'] : []),
      'logs/cucumber.log',
      'report-unavailable.txt',
    ])
  })

  it('still refuses a run with no artifacts', async () => {
    mockFindFirst.mockResolvedValue({ runId: 'run-1', targetProjectId: 'p1', testCases: [] })
    mockReadBytes.mockRejectedValue(new ServiceError('Missing', 'NOT_FOUND', 404))
    const response = await GET(new NextRequest('http://localhost/api/test-runs/run-1/download?targetProjectId=p1'), {
      params: Promise.resolve({ runId: 'run-1' }),
    })
    expect(response.status).toBe(404)
    expect(ZipStream.prototype.entry).not.toHaveBeenCalled()
  })

  it('returns an opaque conflict for oversized capsule archives', async () => {
    mockFindFirst.mockResolvedValue({
      runId: 'run-1',
      targetProjectId: 'p1',
      testCases: [
        { id: 'one', testCaseId: 'one', tracePath: 'traces/one.zip' },
        { id: 'two', testCaseId: 'two', tracePath: 'traces/two.zip' },
      ],
    })
    mockReadBytes.mockResolvedValue({ bytes: Buffer.alloc(70 * 1024 * 1024) })
    const response = await GET(new NextRequest('http://localhost/api/test-runs/run-1/download?targetProjectId=p1'), {
      params: Promise.resolve({ runId: 'run-1' }),
    })
    expect(response.status).toBe(409)
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    await expect(response.json()).resolves.toEqual({ error: 'Artifact integrity conflict.' })
  })
  it('returns exact verified native code as a scoped download', async () => {
    mockFindFirst.mockResolvedValue({ runId: 'r1', targetProjectId: 'p1', testCases: [] })
    mockReadNative.mockResolvedValueOnce({ filename: 'appraise.selenium.cjs', source: 'reviewed native code' })
    const request = new NextRequest(
      'http://localhost/api/test-runs/r1/download?targetProjectId=p1&artifact=native-source',
    )
    const response = await GET(request, { params: Promise.resolve({ runId: 'r1' }) })
    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Disposition')).toContain('appraise.selenium.cjs')
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(await response.text()).toBe('reviewed native code')
    expect(mockReadNative).toHaveBeenCalledWith({ runId: 'r1', expectedTargetProjectId: 'p1' })
    mockReadNative.mockResolvedValueOnce(null)
    const missing = await GET(request, { params: Promise.resolve({ runId: 'r1' }) })
    expect(missing.status).toBe(404)
    expect(missing.headers.get('Cache-Control')).toBe('private, no-store')
  })
})
