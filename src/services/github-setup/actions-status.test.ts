import { createHash } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { githubActionsWorkflow, playwrightWorkflowPath } from '@/lib/project-export/playwright-project'
import type { ActiveProjectContext } from '@/services/target-project/target-project-service'

import { readActionsStatus } from './actions-status'
import { cliReply } from './gh-draft'
import { localCheckout } from './github-setup'
import { readGithubSetupPreference } from './preferences'

vi.mock('./gh-draft', async original => ({
  ...(await original<typeof import('./gh-draft')>()),
  cliReply: vi.fn(),
}))
vi.mock('./github-setup', async original => ({
  ...(await original<typeof import('./github-setup')>()),
  localCheckout: vi.fn(),
}))
vi.mock('./preferences', () => ({ readGithubSetupPreference: vi.fn() }))

const project: ActiveProjectContext = {
  id: 'north',
  displayName: 'Receipt',
  kind: 'LOCAL_WORKSPACE',
  canonicalPath: '/fixture/north',
  canonicalIdentity: 'path:/fixture/north',
  normalizedRemoteOrigin: null,
  source: 'url',
}
const revision = 'a'.repeat(40)
const base = 'b'.repeat(40)
const repository = 'north/receipt'
const repoId = 418
const branch = 'release/receipt'
const workflowId = 812
const prefix = '/repos/' + repository
const config = { repository, repositoryId: repoId, account: 'fixture', accountId: 42, branch }
const workflow = { id: workflowId, path: playwrightWorkflowPath, state: 'active' }
const fileBytes = Buffer.from(githubActionsWorkflow())
const file = {
  path: playwrightWorkflowPath,
  type: 'file',
  encoding: 'base64',
  size: fileBytes.length,
  sha: createHash('sha1')
    .update('blob ' + fileBytes.length + '\0')
    .update(fileBytes)
    .digest('hex'),
  content: fileBytes.toString('base64').replace(/.{60}/g, '$&\n'),
}
const passing = {
  id: 999,
  run_attempt: 2,
  workflow_id: workflowId,
  repository: { id: repoId },
  head_repository: { id: repoId },
  head_branch: branch,
  head_sha: revision,
  event: 'workflow_dispatch',
  status: 'completed',
  conclusion: 'success',
}
const response = (data: unknown, status = 200) => ({ body: JSON.stringify(data), status, scopes: undefined })
type Overrides = Partial<
  Record<
    'user' | 'repo' | 'tip' | 'defaultTip' | 'registry' | 'file' | 'defaultFile' | 'list' | 'exact',
    (...args: string[]) => ReturnType<typeof response>
  >
>
function gh(overrides: Overrides = {}) {
  vi.mocked(cliReply).mockImplementation(async (_bin, endpoint) => {
    const path = endpoint.slice(prefix.length)
    if (endpoint === '/user') return overrides.user?.() ?? response({ login: 'fixture', id: 42 })
    if (endpoint === prefix)
      return (
        overrides.repo?.() ??
        response({ id: repoId, full_name: repository, default_branch: 'main', archived: false, disabled: false })
      )
    if (path === '/branches/release%2Freceipt')
      return overrides.tip?.() ?? response({ name: branch, commit: { sha: revision } })
    if (path === '/branches/main') return overrides.defaultTip?.() ?? response({ name: 'main', commit: { sha: base } })
    if (path === '/actions/workflows?per_page=100')
      return overrides.registry?.() ?? response({ total_count: 1, workflows: [workflow] })
    if (path === '/contents/' + playwrightWorkflowPath + '?ref=' + revision) return overrides.file?.() ?? response(file)
    if (path === '/contents/' + playwrightWorkflowPath + '?ref=' + base)
      return overrides.defaultFile?.() ?? response(file)
    if (path === '/actions/workflows/812/runs?branch=release%2Freceipt&head_sha=' + revision + '&per_page=100')
      return overrides.list?.() ?? response({ total_count: 1, workflow_runs: [passing] })
    if (path === '/actions/runs/999/attempts/2') return overrides.exact?.() ?? response(passing)
    throw new Error('Unexpected fixture endpoint')
  })
}
beforeEach(() => {
  vi.resetAllMocks()
  vi.stubEnv('APPRAISE_GITHUB_CLI_ENABLED', '1')
  vi.stubEnv('APPRAISE_GITHUB_CLI_PATH', process.execPath)
  vi.mocked(readGithubSetupPreference).mockResolvedValue(config)
  vi.mocked(localCheckout).mockResolvedValue({ ok: true, head: base, stamp: '1'.repeat(64), branch })
  gh()
})
afterEach(() => vi.unstubAllEnvs())

async function scope() {
  const result = await readActionsStatus(project, {})
  if (result.state !== 'observed') throw new Error('Fixture status unavailable')
  return result.scope
}

it.each([
  ['queued', null, 'Queued'],
  ['in_progress', null, 'In progress'],
  ['completed', 'success', 'Passed'],
  ['completed', 'failure', 'Failed'],
  ['completed', 'cancelled', 'Cancelled'],
  ['completed', null, 'Completed · no pass/fail conclusion verified'],
  ['queued', 'success', 'Status unavailable'],
])('reads GitHub status %s %s as %s, without a report assertion', async (status, conclusion, label) => {
  gh({
    list: () => response({ total_count: 2, workflow_runs: [passing, { ...passing, id: 122, status, conclusion }] }),
  })
  await expect(readActionsStatus(project, {})).resolves.toMatchObject({
    state: 'observed',
    revision,
    runs: [
      { id: 999, attempt: 2 },
      { id: 122, attempt: 2, status: label },
    ],
  })
  expect(vi.mocked(cliReply).mock.calls.every(call => call.length === 2)).toBe(true)
})

it.each<[string, Overrides, string]>([
  ['not registered', { registry: () => response({ total_count: 0, workflows: [] }) }, 'not-registered'],
  [
    'disabled',
    { registry: () => response({ total_count: 1, workflows: [{ ...workflow, state: 'disabled_manually' }] }) },
    'stale-workflow',
  ],
  ['changed target file', { file: () => response({ ...file, content: 'AAAA' }) }, 'stale-workflow'],
  ['missing default file', { defaultFile: () => response({}, 404) }, 'stale-workflow'],
  ['wrong branch', { tip: () => response({ name: 'main', commit: { sha: revision } }) }, 'stale-revision'],
  ['changed account', { user: () => response({ login: 'fixture', id: 49 }) }, 'account-changed'],
  ['expired session', { user: () => response({}, 401) }, 'reconnect'],
  ['private repo unavailable', { repo: () => response({}, 404) }, 'unavailable'],
  [
    'changed repository',
    {
      repo: () => response({ id: 7, full_name: repository, default_branch: 'main', archived: false, disabled: false }),
    },
    'repository-changed',
  ],
  ['incomplete run collection', { list: () => response({ total_count: 2, workflow_runs: [passing] }) }, 'unavailable'],
  [
    'duplicate run identity',
    { list: () => response({ total_count: 2, workflow_runs: [passing, passing] }) },
    'mismatched-run',
  ],
])('fails closed for %s', async (_, overrides, state) => {
  gh(overrides)
  await expect(readActionsStatus(project, {})).resolves.toEqual({ state })
})

it('lists the latest runs when the daily timer has run the same revision more than 100 times', async () => {
  const workflow_runs = Array.from({ length: 100 }, (_, index) => ({ ...passing, id: 1000 + index, event: 'schedule' }))
  gh({ list: () => response({ total_count: 130, workflow_runs }) })
  const status = await readActionsStatus(project, {})
  expect(status.state === 'observed' && status.runs).toHaveLength(100)
})

it('keeps the exact run id, attempt, workflow, head and repository bound to the selected scope', async () => {
  const query = { scope: await scope(), run: '999', attempt: '2' }
  await expect(readActionsStatus(project, query)).resolves.toMatchObject({
    exact: { id: 999, attempt: 2, status: 'Passed' },
    runs: [],
  })
  for (const drift of [
    { id: 1000 },
    { run_attempt: 3 },
    { head_branch: 'other' },
    { head_sha: base },
    { head_repository: { id: 55 } },
    { repository: { id: 55 } },
    { workflow_id: 777 },
    { event: 'pull_request' },
  ]) {
    gh({ exact: () => response({ ...passing, ...drift }) })
    await expect(readActionsStatus(project, query)).resolves.toEqual({ state: 'mismatched-run' })
  }
  vi.mocked(cliReply).mockClear()
  await expect(readActionsStatus({ ...project, id: 'south' }, query)).resolves.toEqual({ state: 'stale-revision' })
  expect(vi.mocked(cliReply).mock.calls.map(call => call[1])).not.toContain(prefix + '/actions/runs/999/attempts/2')
})

it('refuses status if the configured branch moves inside the observation', async () => {
  let reads = 0
  gh({ tip: () => response({ name: branch, commit: { sha: reads++ ? base : revision } }) })
  await expect(readActionsStatus(project, {})).resolves.toEqual({ state: 'stale-revision' })
})

it('rejects duplicate and missing selection parameters without any provider call', async () => {
  await expect(readActionsStatus(project, { scope: ['x', 'y'], run: '999' })).resolves.toEqual({
    state: 'mismatched-run',
  })
  await expect(readActionsStatus(project, { run: '999' })).resolves.toEqual({ state: 'mismatched-run' })
  expect(cliReply).not.toHaveBeenCalled()
})

it('does not contact GitHub without the host opt-in and a saved project connection', async () => {
  vi.mocked(readGithubSetupPreference).mockResolvedValueOnce(null)
  await expect(readActionsStatus(project, {})).resolves.toEqual({ state: 'unconnected' })
  vi.stubEnv('APPRAISE_GITHUB_CLI_ENABLED', '0')
  await expect(readActionsStatus(project, {})).resolves.toEqual({ state: 'unavailable' })
  expect(cliReply).not.toHaveBeenCalled()
  expect(localCheckout).not.toHaveBeenCalled()
})

it('withholds the selected attempt if the active account changes during the read', async () => {
  const query = { scope: await scope(), run: '999', attempt: '2' }
  let accountReads = 0
  gh({ user: () => response({ login: 'fixture', id: accountReads++ === 0 ? 42 : 49 }) })
  await expect(readActionsStatus(project, query)).resolves.toEqual({ state: 'account-changed' })
})

it('does not display a run when the checkout is replaced during the read', async () => {
  vi.mocked(localCheckout)
    .mockResolvedValueOnce({ ok: true, head: base, stamp: '1'.repeat(64), branch })
    .mockResolvedValueOnce({ ok: true, head: base, stamp: '2'.repeat(64), branch })
  await expect(readActionsStatus(project, {})).resolves.toEqual({ state: 'repository-changed' })
})

it('preserves an exact legacy attempt link when recheck adds the same checkout identity', async () => {
  const original = await readActionsStatus(project, {})
  if (original.state !== 'observed') throw new Error('Fixture status unavailable')
  vi.mocked(readGithubSetupPreference).mockResolvedValue({ ...config, checkout: '1'.repeat(64) })
  await expect(readActionsStatus(project, { scope: original.scope, run: '999', attempt: '2' })).resolves.toMatchObject({
    state: 'observed',
    exact: { id: 999, attempt: 2, status: 'Passed' },
  })
})
