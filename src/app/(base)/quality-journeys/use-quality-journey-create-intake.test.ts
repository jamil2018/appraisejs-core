// @vitest-environment jsdom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  hash: vi.fn(),
  create: vi.fn(),
  save: vi.fn(),
  confirm: vi.fn(),
  push: vi.fn(),
  toast: vi.fn(),
  ensureEnvironment: vi.fn(),
  fetch: vi.fn(),
}))

vi.mock('@/lib/quality-journey/requirement-browser', () => ({ hashQualityJourneyRequirementForBrowser: mocks.hash }))
vi.mock('@/hooks/use-toast', () => ({ toast: mocks.toast }))
vi.mock('./quality-journey-actions', () => ({
  archiveQualityJourneyDraftAction: vi.fn(),
  confirmQualityJourneyDraftAction: mocks.confirm,
  createQualityJourneyDraftAction: mocks.create,
  ensureQualityJourneyIntakeEnvironmentAction: mocks.ensureEnvironment,
  restoreQualityJourneyDraftAction: vi.fn(),
  saveQualityJourneyDraftAction: mocks.save,
}))

import { useQualityJourneyCreateIntake } from './use-quality-journey-create-intake'

const hash = `sha256:${'c'.repeat(64)}`
const draft = {
  id: 'draft-1',
  version: 4,
  draftHash: `sha256:${'a'.repeat(64)}`,
  currentStep: 3,
  requirement: { objective: 'Checkout', includedScope: ['Order'], desiredEvidenceSignals: ['Order ID'] },
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

function renderIntake() {
  return renderHook(() => useQualityJourneyCreateIntake({ draft, projectId: 'project-1', push: mocks.push }))
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.resetAllMocks()
  mocks.save.mockResolvedValue({
    success: true,
    data: { draft: { ...draft, version: 5, draftHash: `sha256:${'b'.repeat(64)}` } },
  })
  mocks.confirm.mockResolvedValue({ success: true, data: { journeyId: 'journey-1' } })
  mocks.fetch.mockResolvedValue({ json: async () => ({ success: true, data: { draft } }) })
  vi.stubGlobal('fetch', mocks.fetch)
})

afterEach(async () => {
  await act(async () => cleanup())
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('Quality Journey intake asynchronous confirmation', () => {
  it('waits for the captured requirement digest before saving and confirming that same revision', async () => {
    const digest = deferred<string>()
    mocks.hash.mockReturnValue(digest.promise)
    const { result } = renderIntake()
    await act(async () => result.current.actions.submit())
    expect(mocks.save).not.toHaveBeenCalled()
    expect(mocks.confirm).not.toHaveBeenCalled()
    expect(mocks.hash).toHaveBeenCalledWith(expect.objectContaining({ objective: 'Checkout' }))

    await act(async () => digest.resolve(hash))
    expect(mocks.save).toHaveBeenCalledWith(
      expect.objectContaining({ requirement: mocks.hash.mock.calls[0]![0] }),
      'project-1',
      true,
    )
    expect(mocks.confirm).toHaveBeenCalledWith(
      {
        draftId: 'draft-1',
        expectedVersion: 5,
        expectedDraftHash: `sha256:${'b'.repeat(64)}`,
        requirementHash: hash,
      },
      'project-1',
    )
    expect(mocks.push).toHaveBeenCalledWith('/quality-journeys/journey-1?project=project-1')
  })

  it('does not enqueue the captured requirement if the user edits while its digest is pending', async () => {
    const digest = deferred<string>()
    mocks.hash.mockReturnValue(digest.promise)
    const { result } = renderIntake()
    await act(async () => result.current.actions.submit())
    act(() => result.current.update({ objective: 'Changed checkout' }))
    await act(async () => digest.resolve(hash))

    expect(mocks.save).not.toHaveBeenCalled()
    expect(mocks.confirm).not.toHaveBeenCalled()
    expect(result.current.state.error).toMatch(/brief changed/i)
    expect(result.current.requirement.objective).toBe('Changed checkout')
  })

  it('keeps the latest-save guard when an edit arrives after hashing but before the save completes', async () => {
    const save = deferred<unknown>()
    mocks.hash.mockResolvedValue(hash)
    mocks.save.mockReturnValue(save.promise)
    const { result } = renderIntake()
    await act(async () => result.current.actions.submit())
    expect(mocks.save).toHaveBeenCalledOnce()
    act(() => result.current.update({ objective: 'Newer checkout' }))
    await act(async () => save.resolve({ success: true, data: { draft: { ...draft, version: 5 } } }))

    expect(mocks.confirm).not.toHaveBeenCalled()
    expect(result.current.saveStatus).toBe('dirty')
  })

  it('does not save or confirm when digest generation fails', async () => {
    mocks.hash.mockRejectedValue(new Error('Digest unavailable'))
    const { result } = renderIntake()
    await act(async () => result.current.actions.submit())

    expect(mocks.save).not.toHaveBeenCalled()
    expect(mocks.confirm).not.toHaveBeenCalled()
    expect(mocks.push).not.toHaveBeenCalled()
    expect(result.current.state.error).toMatch(/unable to verify/i)
  })
  it('replays the exact confirmation after a lost response without saving another draft version', async () => {
    mocks.hash.mockResolvedValue(hash)
    mocks.confirm.mockRejectedValueOnce(new Error('Connection lost')).mockResolvedValueOnce({
      success: true,
      data: { journeyId: 'journey-1', replayed: true },
    })
    const { result } = renderIntake()
    await act(async () => result.current.actions.submit())
    const original = mocks.confirm.mock.calls[0]![0]
    expect(result.current.state.error).toMatch(/response was interrupted/i)
    await act(async () => result.current.actions.submit())
    expect(mocks.save).toHaveBeenCalledOnce()
    expect(mocks.hash).toHaveBeenCalledOnce()
    expect(mocks.confirm).toHaveBeenNthCalledWith(2, original, 'project-1')
    expect(mocks.push).toHaveBeenCalledOnce()
  })
  it('recovers the first save with its original payload before saving later edits', async () => {
    mocks.create.mockRejectedValueOnce(new Error('Lost draft response')).mockResolvedValueOnce({
      success: true,
      data: { draft: { ...draft, version: 1 } },
    })
    const { result } = renderHook(() => useQualityJourneyCreateIntake({ projectId: 'project-1', push: mocks.push }))
    act(() => result.current.update({ objective: 'First brief' }))
    await act(async () => {
      await result.current.actions.enqueueSave()
    })
    expect(result.current.saveStatus).toBe('failed')
    act(() => result.current.update({ objective: 'Refined brief' }))
    await act(async () => {
      await result.current.actions.enqueueSave()
    })
    expect(mocks.create.mock.calls[1]![0]).toEqual(mocks.create.mock.calls[0]![0])
    expect(mocks.create.mock.calls[0]![0].requirement).toEqual({ objective: 'First brief' })
    expect(mocks.save).toHaveBeenCalledWith(
      expect.objectContaining({ requirement: { objective: 'Refined brief' } }),
      'project-1',
      true,
    )
    expect(result.current.saveStatus).toBe('saved')
  })
})

describe('Quality Journey draft departure', () => {
  it('keeps edits local and saves only the final brief and model on departure', async () => {
    const { result, unmount } = renderHook(() =>
      useQualityJourneyCreateIntake({ projectId: 'project-1', push: mocks.push }),
    )
    act(() => result.current.update({ objective: 'Early draft' }))
    await act(async () => vi.advanceTimersByTimeAsync(2_000))
    act(() =>
      result.current.update({ objective: 'Latest brief', managedWorkerProvider: 'CURSOR', managedWorkerModel: 'auto' }),
    )
    await act(async () => vi.advanceTimersByTimeAsync(2_000))
    expect(mocks.create).not.toHaveBeenCalled()
    expect(mocks.save).not.toHaveBeenCalled()
    expect(mocks.fetch).not.toHaveBeenCalled()

    await act(async () => unmount())
    expect(mocks.fetch).toHaveBeenCalledOnce()
    const [url, options] = mocks.fetch.mock.calls[0]!
    expect(url).toBe('/api/quality-journeys/drafts?project=project-1')
    expect(options.keepalive).toBe(true)
    expect(JSON.parse(options.body)).toMatchObject({
      kind: 'create',
      input: {
        requirement: { objective: 'Latest brief' },
        managedWorkerProvider: 'CURSOR',
        managedWorkerModel: 'auto',
      },
    })
    expect(mocks.confirm).not.toHaveBeenCalled()
  })

  it('sends a keepalive save when the page hides before React unmounts', async () => {
    const { result, unmount } = renderIntake()
    act(() => result.current.update({ objective: 'Save across a browser reload' }))
    await act(async () => {
      window.dispatchEvent(new Event('pagehide'))
    })
    expect(mocks.fetch).toHaveBeenCalledOnce()
    const [, options] = mocks.fetch.mock.calls[0]!
    expect(options.keepalive).toBe(true)
    expect(JSON.parse(options.body)).toMatchObject({
      kind: 'save',
      input: { draftId: draft.id, requirement: { objective: 'Save across a browser reload' } },
    })
    await act(async () => unmount())
    expect(mocks.fetch).toHaveBeenCalledOnce()
  })

  it('skips draft creation and unload warnings for model-only changes to an empty brief', async () => {
    const { result, unmount } = renderHook(() =>
      useQualityJourneyCreateIntake({ projectId: 'project-1', push: mocks.push }),
    )
    act(() => result.current.update({ managedWorkerProvider: 'CLAUDE_CODE', managedWorkerModel: 'sonnet' }))
    const unload = new Event('beforeunload', { cancelable: true })
    expect(window.dispatchEvent(unload)).toBe(true)
    await act(async () => unmount())
    expect(mocks.fetch).not.toHaveBeenCalled()
    expect(mocks.create).not.toHaveBeenCalled()
  })

  it('updates an existing draft with the original version after deciding on a model', async () => {
    const { result, unmount } = renderIntake()
    act(() => result.current.update({ managedWorkerModel: 'gpt-6.2-sol' }))
    await act(async () => unmount())
    const [, options] = mocks.fetch.mock.calls[0]!
    expect(JSON.parse(options.body)).toMatchObject({
      kind: 'save',
      input: { draftId: draft.id, expectedVersion: draft.version, managedWorkerModel: 'gpt-6.2-sol' },
    })
  })

  it('does not duplicate an explicit save that finishes during departure', async () => {
    const save = deferred<unknown>()
    mocks.save.mockReturnValueOnce(save.promise)
    const { result, unmount } = renderIntake()
    act(() => result.current.update({ objective: 'Latest brief' }))
    await act(async () => {
      void result.current.actions.enqueueSave()
    })
    unmount()
    await act(async () => save.resolve({ success: true, data: { draft: { ...draft, version: 5 } } }))
    expect(mocks.save).toHaveBeenCalledOnce()
    expect(mocks.fetch).not.toHaveBeenCalled()
  })

  it('retains the original pending draft mutation for retry after a failed departure save', async () => {
    mocks.fetch.mockRejectedValueOnce(new Error('Connection lost'))
    const { result, unmount } = renderHook(() =>
      useQualityJourneyCreateIntake({ projectId: 'project-1', push: mocks.push }),
    )
    act(() => result.current.update({ objective: 'Recover this brief' }))
    await act(async () => unmount())
    const { action } = mocks.toast.mock.calls[0]![0]
    expect(action.props.children).toBe('Retry save')
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false)
    await act(async () => action.props.onClick())
    expect(mocks.fetch).toHaveBeenCalledTimes(2)
    expect(mocks.fetch.mock.calls[1]).toEqual(mocks.fetch.mock.calls[0])
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(true)
  })

  it('warns before unloading while an in-app departure save is still pending', async () => {
    const write = deferred<unknown>()
    mocks.fetch.mockReturnValueOnce(write.promise)
    const { result, unmount } = renderIntake()
    act(() => result.current.update({ objective: 'Pending brief' }))
    await act(async () => unmount())
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false)

    await act(async () => write.resolve({ json: async () => ({ success: true, data: { draft } }) }))
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(true)
  })
})
