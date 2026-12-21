import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { vi, type TestContext } from 'vitest'

export async function useClaudeFixtureHome({ onTestFinished }: TestContext) {
  const home = await mkdtemp(path.join(tmpdir(), 'appraise-claude-home-'))
  vi.stubEnv('HOME', home)
  onTestFinished(async () => {
    vi.unstubAllEnvs()
    await rm(home, { recursive: true, force: true })
  })
}
