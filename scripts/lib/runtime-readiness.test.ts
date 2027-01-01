import { describe, expect, it, vi } from 'vitest'

import { ensureCucumberRuntimeReadiness, ensureSelectedRuntimeReadiness } from './runtime-readiness.mjs'

describe('Cucumber runtime readiness', () => {
  it('does not rebuild an existing runtime entrypoint', () => {
    const spawnSync = vi.fn()
    expect(ensureCucumberRuntimeReadiness('npm', { cwd: '/repo', existsSync: () => true, spawnSync })).toMatchObject({
      built: false,
    })
    expect(spawnSync).not.toHaveBeenCalled()
  })

  it('builds a missing runtime entrypoint before startup', () => {
    const spawnSync = vi.fn().mockReturnValue({ status: 0 })
    const existsSync = vi.fn().mockReturnValueOnce(false).mockReturnValue(true)
    expect(ensureCucumberRuntimeReadiness('npm', { cwd: '/repo', existsSync, spawnSync, stdio: 'pipe' })).toMatchObject(
      { built: true },
    )
    expect(spawnSync).toHaveBeenCalledWith(
      'npm',
      ['run', 'build:cucumber-runtime'],
      expect.objectContaining({ cwd: '/repo', stdio: 'pipe' }),
    )
  })

  it('fails startup if the runtime build does not produce its entrypoint', () => {
    expect(() =>
      ensureCucumberRuntimeReadiness('npm', {
        cwd: '/repo',
        existsSync: () => false,
        spawnSync: () => ({ status: 0 }),
        stdio: 'pipe',
      }),
    ).toThrow('did not produce')
  })
})

describe('native review startup readiness', () => {
  it('does not build or require the legacy executable when explicitly opted in', () => {
    const spawnSync = vi.fn()
    const existsSync = vi.fn((file: string) => !file.includes('cucumber-runtime'))
    expect(
      ensureSelectedRuntimeReadiness('npm', {
        cwd: '/repo',
        env: { APPRAISE_ENGINE_NATIVE_REVIEW: '1' },
        spawnSync,
        existsSync,
      }),
    ).toMatchObject({ mode: 'native', built: false })
    expect(spawnSync).not.toHaveBeenCalled()
    expect(existsSync.mock.calls.every(([file]) => !file.includes('cucumber-runtime'))).toBe(true)
  })
  it('fails native startup if a required native helper is missing, without legacy fallback', () => {
    const spawnSync = vi.fn()
    expect(() =>
      ensureSelectedRuntimeReadiness('npm', {
        cwd: '/repo',
        env: { APPRAISE_ENGINE_NATIVE_REVIEW: '1' },
        spawnSync,
        existsSync: () => false,
      }),
    ).toThrow('native engine source')
    expect(spawnSync).not.toHaveBeenCalled()
  })
  it('retains normal legacy startup behavior when native review is not opted in', () => {
    expect(ensureSelectedRuntimeReadiness('npm', { cwd: '/repo', env: {}, existsSync: () => true })).toMatchObject({
      mode: 'legacy',
      built: false,
    })
  })
})
