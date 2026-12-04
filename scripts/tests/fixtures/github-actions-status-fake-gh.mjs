#!/usr/bin/env node
import { appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const root = import.meta.dirname
const [, , command, endpoint, hostFlag, host, methodFlag, method, output, ...flags] = process.argv
const log = entry => appendFileSync(join(root, 'gh-reads.jsonl'), JSON.stringify(entry) + '\n')
const envIsClean = !Object.keys(process.env).some(key => /^(GH_TOKEN|GITHUB_TOKEN|GH_DEBUG|GH_REPO)$/.test(key))
log({ method, endpoint, envIsClean })
const expectedHeaders = [
  '--header',
  'Accept: application/vnd.github+json',
  '--header',
  'X-GitHub-Api-Version: 2022-11-28',
]
if (
  command !== 'api' ||
  hostFlag !== '--hostname' ||
  host !== 'github.com' ||
  methodFlag !== '--method' ||
  method !== 'GET' ||
  !envIsClean ||
  process.env.GH_PROMPT_DISABLED !== '1' ||
  (output === '--include'
    ? JSON.stringify(flags) !== JSON.stringify(expectedHeaders)
    : output !== '--jq' || flags.length !== 1)
) {
  process.exit(90)
}
const state = JSON.parse(readFileSync(join(root, 'actions-fixture.json'), 'utf8'))
const match = /^repos\/(north|south)\/receipt(?=\/|$)/.exec(endpoint)
const key = match?.[1]
const remote = state.repositories[key]
const path = endpoint.slice(match?.[0].length ?? 0)
const respond = (payload, status = 200) => {
  if (output === '--include') process.stdout.write('HTTP/2.0 ' + status + ' Fixture\r\n\r\n')
  process.stdout.write(JSON.stringify(payload))
  if (status >= 400) process.exitCode = 1
}

if (endpoint === 'user') {
  if (state.unauthorized) respond({}, 401)
  else respond({ login: 'fixture-actor', id: state.account ?? 42 })
} else if (!remote) {
  process.exitCode = 91
} else if (!path) {
  respond({
    id: remote.reportedRepoId ?? remote.id,
    full_name: key + '/receipt',
    default_branch: 'main',
    private: true,
    archived: false,
    disabled: false,
    push: false,
  })
} else if (path === '/branches/main') {
  if (remote.missingBranch) respond({}, 404)
  else
    respond(
      output === '--jq'
        ? { name: 'main', sha: remote.revision }
        : {
            name: 'main',
            commit: { sha: remote.revision },
          },
    )
} else if (path === '/actions/workflows?per_page=100') {
  const workflows = remote.unregistered
    ? []
    : [
        {
          id: remote.workflowId,
          path: state.file.path,
          state: 'active',
        },
      ]
  respond({ total_count: workflows.length, workflows })
} else if (path === '/contents/' + state.file.path + '?ref=' + remote.revision) {
  respond(remote.changedFile ? { ...state.file, content: 'AAAA' } : state.file)
} else if (
  path ===
  '/actions/workflows/' +
    remote.workflowId +
    '/runs?branch=main&head_sha=' +
    remote.revision +
    '&event=workflow_dispatch&per_page=100'
) {
  respond({ total_count: remote.runs.length, workflow_runs: remote.runs })
} else if (path.startsWith('/actions/runs/')) {
  const exact = /^\/actions\/runs\/(\d+)\/attempts\/(\d+)$/.exec(path)
  const row = remote.runs.find(run => String(run.id) === exact?.[1] && String(run.run_attempt) === exact?.[2])
  if (!row) respond({}, 404)
  else
    respond(
      remote.mismatchedAttempt
        ? { ...row, repository: { id: 9999 }, artifacts_url: 'https://example.invalid/unverified' }
        : row,
    )
} else {
  process.exitCode = 92
}
