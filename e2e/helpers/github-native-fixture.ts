import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import prisma from '../../src/config/db-config'
import { githubActionsWorkflow, playwrightWorkflowPath } from '../../src/lib/project-export/playwright-project'
import { createTargetProjectFixture } from '../../src/test/migrated-test-database'

const executable = String.raw`
import { appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const args = process.argv.slice(2)
const endpoint = args[1]
const log = join(import.meta.dirname, 'requests.jsonl')
appendFileSync(log, JSON.stringify({ endpoint, method: args[5], cwd: process.cwd() }) + '\n')
if (args[0] !== 'api' || args.slice(2, 6).join(' ') !== '--hostname github.com --method GET' || process.cwd() !== '/')
  process.exit(5)
const { mode, repos, workflow, status, attempt, pullHead, otherRun, checkResult } = JSON.parse(
  readFileSync(join(import.meta.dirname, 'state.json'), 'utf8'),
)
if (mode === 'offline') {
  process.stderr.write('gh: lookup api.github.com: no such host\n')
  process.exit(1)
}
if (mode === 'signed-out') {
  process.stderr.write('Run gh auth login to get started.\n')
  process.exit(1)
}
const projected = args[6] === '--jq'
function respond(value, code = 200) {
  if (projected && code !== 200) process.stderr.write('HTTP ' + code + '\n')
  else process.stdout.write((projected ? '' : 'HTTP/2.0 ' + code + '\r\n\r\n') + JSON.stringify(value))
  process.exit(code === 200 ? 0 : 1)
}
if (endpoint === 'user') respond({ id: 42, login: 'octocat' })
const name = Object.keys(repos).find(repo => endpoint === 'repos/' + repo || endpoint.startsWith('repos/' + repo + '/'))
if (!name) respond({}, 404)
const { id, head } = repos[name]
const path = endpoint.slice(('repos/' + name).length)
const repository = { id, full_name: name, private: true, default_branch: 'main', archived: false, disabled: false }
if (!path) respond(projected ? { ...repository, push: false } : { ...repository, permissions: { push: false } })
if (path === '/branches/main')
  respond(projected ? { name: 'main', sha: head } : { name: 'main', commit: { sha: head }, protected: false })
if (path === '/branches/feature%2Freview')
  respond({ name: 'feature/review', commit: { sha: head }, protected: false })
if (path.startsWith('/pulls?')) {
  const query = new URLSearchParams(path.split('?')[1])
  if (query.get('state') !== 'open' || query.get('head') !== name.split('/')[0] + ':feature/review' ||
      query.get('base') !== 'main') respond({}, 400)
  respond([{ number: 17, state: 'open', body: null,
    head: { ref: 'feature/review', sha: head, repo: { id } }, base: { ref: 'main', sha: head, repo: { id } } }])
}
const workflowId = 610
if (path === '/actions/workflows?per_page=100')
  respond(mode === 'not-registered'
    ? { total_count: 0, workflows: [] }
    : { total_count: 1, workflows: [{ id: workflowId, path: workflow.path, state: 'active' }] })
if (path.startsWith('/contents/') && path.endsWith('?ref=' + head)) respond(workflow)
function run(number, phase, runId = 722) {
  return {
    id: runId, run_attempt: number, workflow_id: workflowId, repository: { id }, head_repository: { id },
    head_branch: 'main', head_sha: head, event: 'workflow_dispatch',
    status: phase === 'success' || phase === 'failure' ? 'completed' : phase,
    conclusion: phase === 'success' || phase === 'failure' ? phase : null,
  }
}
if (path.startsWith('/actions/workflows/610/runs?')) {
  const query = new URLSearchParams(path.split('?')[1])
  if (query.get('branch') !== 'main' || query.get('head_sha') !== head || query.get('event') !== 'workflow_dispatch')
    respond({}, 404)
  const runs = status === 'none' ? [] : [run(attempt, status)]
  if (otherRun) runs.unshift(run(1, otherRun, 811))
  respond({ total_count: runs.length, workflow_runs: runs })
}
if (path === '/actions/runs/722/attempts/1' && status !== 'none') respond(run(1, attempt === 1 ? status : 'failure'))
if (path === '/actions/runs/722/attempts/2' && attempt === 2) respond(run(2, status))
if (path === '/actions/runs/811/attempts/1' && otherRun) respond(run(1, otherRun, 811))
if (path === '/pulls/17' || path === '/pulls/18') {
  const number = Number(path.split('/').at(-1))
  respond({
    id: 800 + number, number, state: 'open', draft: false, title: 'Refine review filters',
    body: 'Summary for the fixture change.', changed_files: 1,
    base: { ref: 'main', sha: head, repo: { id } },
    head: { ref: 'feature/review', sha: pullHead, repo: { id: number === 17 ? id : 99 } },
  })
}
if (path === '/pulls/17/files?per_page=50')
  respond([{ filename: 'review.txt', status: 'modified', patch: '@@ -1 +1 @@\n-original\n+Hosted preview' }])
if (path === '/issues/17/comments?per_page=50')
  respond([{ id: 101, user: { login: 'reviewer' }, body: 'Fixture discussion.' }])
if (path === '/pulls/17/comments?per_page=50')
  respond([{ id: 102, user: { login: 'reviewer' }, body: 'Fixture inline comment.', path: 'review.txt',
    line: 1, side: 'RIGHT', commit_id: pullHead }])
if (path === '/commits/' + pullHead + '/check-runs?per_page=50')
  respond({ total_count: 1, check_runs: [{ id: 103, name: 'Fixture checks', head_sha: pullHead,
    status: 'completed', conclusion: checkResult ?? 'success' }] })
respond({}, 404)
`

type State = {
  mode: 'online' | 'offline' | 'signed-out' | 'not-registered'
  status: 'none' | 'queued' | 'in_progress' | 'success' | 'failure'
  attempt: number
  pullHead: string
  otherRun?: 'queued' | 'failure'
  checkResult?: 'success' | 'failure'
}

export async function setupNativeFixture(directory: string, worker: number) {
  await mkdir(directory, { recursive: true, mode: 0o700 })
  await writeFile(join(directory, 'gh'), '#!' + process.execPath + '\n' + executable, { mode: 0o700 })
  await writeFile(join(directory, 'requests.jsonl'), '', { mode: 0o600 })
  const gitLog = join(directory, 'git-reads.log')
  await writeFile(gitLog, '', { mode: 0o600 })
  await writeFile(
    join(directory, 'git'),
    String.raw`#!/bin/sh
printf '%s\n' "$PWD" >> "$(dirname "$0")/git-reads.log"
exec /usr/bin/git "$@"
`,
    { mode: 0o700 },
  )
  const projects = await Promise.all(
    ['alpha', 'beta'].map(async (name, index) => {
      const checkout = join(directory, worker + '-' + name)
      await mkdir(checkout)
      const git = (...args: string[]) =>
        execFileSync('/usr/bin/git', ['-c', 'core.hooksPath=/dev/null', ...args], {
          cwd: checkout,
          env: {
            NODE_ENV: 'test',
            PATH: '/usr/bin:/bin',
            GIT_CONFIG_NOSYSTEM: '1',
            GIT_CONFIG_GLOBAL: '/dev/null',
            GIT_AUTHOR_DATE: '2001-01-01T00:00:00Z',
            GIT_COMMITTER_DATE: '2001-01-01T00:00:00Z',
          },
          encoding: 'utf8',
        }).trim()
      git('init', '-qb', 'main')
      const file = join(checkout, 'review.txt')
      await writeFile(file, 'original\n')
      git('add', '--', 'review.txt')
      git(
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.invalid',
        '-c',
        'commit.gpgsign=false',
        'commit',
        '-qm',
        'Base',
      )
      const head = git('rev-parse', 'HEAD')
      const repository = 'fixture-org/' + name
      git('remote', 'add', 'origin', 'https://github.com/' + repository + '.git')
      git('switch', '-qc', 'feature/review')
      git('config', 'branch.feature/review.remote', 'origin')
      git('config', 'branch.feature/review.merge', 'refs/heads/main')
      await writeFile(file, 'staged preview\n')
      git('add', '--', 'review.txt')
      await writeFile(file, '<b>Working preview</b>\n')
      await writeFile(join(checkout, 'untracked.txt'), 'private fixture text excluded from review\n')
      const id = '00000000-0000-4000-8000-' + String(300 + worker * 2 + index).padStart(12, '0')
      const canonicalIdentity = 'native-integrations-e2e:' + checkout
      const preference = createHash('sha256')
        .update(JSON.stringify([id, canonicalIdentity]))
        .digest('hex')
      await rm(join(process.cwd(), '.appraise', 'github-setup', preference + '.json'), { force: true })
      await createTargetProjectFixture(prisma, {
        id,
        canonicalIdentity,
        kind: 'LOCAL_WORKSPACE',
        fingerprint: id,
        canonicalPath: checkout,
        displayName: 'Native integration fixture',
      })
      return { id, canonicalIdentity, repository, checkout, head, git, file, repositoryId: 418 + index }
    }),
  )
  const workflowBytes = Buffer.from(githubActionsWorkflow())
  const workflow = {
    path: playwrightWorkflowPath,
    type: 'file',
    content: workflowBytes.toString('base64'),
    encoding: 'base64',
    size: workflowBytes.length,
    sha: createHash('sha1')
      .update('blob ' + workflowBytes.length + '\0')
      .update(workflowBytes)
      .digest('hex'),
  }
  let state: State = { mode: 'online', status: 'none', attempt: 1, pullHead: 'f'.repeat(40) }
  async function change(partial: Partial<State>) {
    state = { ...state, ...partial }
    const repos = Object.fromEntries(
      projects.map(project => [project.repository, { id: project.repositoryId, head: project.head }]),
    )
    await writeFile(join(directory, 'state.json'), JSON.stringify({ ...state, repos, workflow }), { mode: 0o600 })
  }
  async function requests() {
    const data = await readFile(join(directory, 'requests.jsonl'), 'utf8')
    return data
      .trim()
      .split('\n')
      .filter(Boolean)
      .map(
        line =>
          JSON.parse(line) as {
            endpoint: string
            method: string
            cwd: string
          },
      )
  }
  await change({})
  return { a: projects[0], b: projects[1], change, requests, gitReads: () => readFile(gitLog, 'utf8') }
}
