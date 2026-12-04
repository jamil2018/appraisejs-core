import { afterEach, expect, it, vi } from 'vitest'

import type { ActiveProjectContext } from '@/services/target-project/target-project-service'

import { configuredLocalGithubDraft, localGithubDraftRequested } from './gh-draft'

afterEach(() => vi.unstubAllEnvs())

it('keeps the stock CLI write transport closed even when all host flags request it', async () => {
  vi.stubEnv('APPRAISE_GITHUB_CLI_ENABLED', '1')
  vi.stubEnv('APPRAISE_GITHUB_CLI_SETUP_WRITE_ENABLED', '1')
  vi.stubEnv('APPRAISE_GITHUB_CLI_PATH', '/must-not-be-opened/gh')
  const project: ActiveProjectContext = {
    id: 'stock-fixture',
    displayName: 'Stock fixture',
    source: 'url',
    kind: 'LOCAL_WORKSPACE',
    canonicalIdentity: 'path:/must-not-be-opened',
    canonicalPath: '/must-not-be-opened',
    normalizedRemoteOrigin: null,
  }
  const resolve = vi.fn(async () => project)
  expect(localGithubDraftRequested()).toBe(true)
  await expect(configuredLocalGithubDraft(project, 'main', 'a'.repeat(40), resolve)).resolves.toBeNull()
  expect(resolve).not.toHaveBeenCalled()
})
