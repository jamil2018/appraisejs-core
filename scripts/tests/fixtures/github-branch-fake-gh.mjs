#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const root = import.meta.dirname
const config = JSON.parse(readFileSync(join(root, 'branch-fixture.json'), 'utf8'))
const [api, endpoint, hostFlag, host, methodFlag, method, output, ...flags] = process.argv.slice(2)
const configuredRepo = 'repos/fixture-org/receipt'
const scope = /^[a-z0-9][a-z0-9/_-]{0,79}$/
const digest = /^[a-f0-9]{64}$/
const revision = /^[a-f0-9]{40}$/
if (
  api !== 'api' ||
  hostFlag !== '--hostname' ||
  host !== 'github.com' ||
  methodFlag !== '--method' ||
  !['GET', 'POST'].includes(method) ||
  !['--jq', '--include'].includes(output) ||
  ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_DEBUG', 'GH_REPO'].some(key => key in process.env) ||
  process.env.GH_PROMPT_DISABLED !== '1' ||
  endpoint.includes('..') ||
  !config.bare.startsWith(root + '/')
)
  process.exit(90)

const git = (args, input) =>
  execFileSync('/usr/bin/git', ['--git-dir=' + config.bare, ...args], {
    stdio: ['pipe', 'pipe', 'pipe'],
    encoding: 'utf8',
    input,
  }).trim()
const ref = key => 'refs/heads/' + key
function tip(key) {
  try {
    return git(['rev-parse', '--verify', ref(key)])
  } catch {
    return null
  }
}
function outputResponse(status, data) {
  if (output === '--include') {
    process.stdout.write('HTTP/2.0 ' + status + ' Fixture\r\n')
    if (endpoint === 'user') process.stdout.write('X-OAuth-Scopes: repo\r\n')
    process.stdout.write('\r\n')
  }
  process.stdout.write(JSON.stringify(data))
  if (status >= 400) process.exitCode = 1
}
function side(branch, sha, id = 418) {
  return { ref: branch, sha, repo: { id } }
}
function record() {
  try {
    return JSON.parse(readFileSync(join(root, 'open-pr.json'), 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

if (method === 'GET') {
  if (endpoint === 'user') outputResponse(200, { id: config.account ?? 42, login: 'octocat' })
  else if (endpoint === configuredRepo) {
    const data = {
      id: 418,
      full_name: 'fixture-org/receipt',
      private: true,
      default_branch: 'main',
      archived: false,
      disabled: false,
    }
    outputResponse(200, output === '--jq' ? { ...data, push: true } : { ...data, permissions: { push: true } })
  } else if (endpoint.startsWith(configuredRepo + '/branches/')) {
    const branch = decodeURIComponent(endpoint.slice((configuredRepo + '/branches/').length))
    if (!scope.test(branch)) process.exit(91)
    const sha = tip(branch)
    outputResponse(
      sha ? 200 : 404,
      sha
        ? output === '--jq'
          ? { name: branch, sha }
          : { name: branch, protected: branch === 'main', commit: { sha } }
        : {},
    )
  } else if (endpoint.startsWith(configuredRepo + '/pulls?')) {
    const query = new URLSearchParams(endpoint.split('?')[1])
    const found = record()
    const branch = query.get('head')?.split(':')[1]
    const base = query.get('base')
    if (config.foreign && branch && base && tip(branch)) {
      outputResponse(200, [
        { number: 99, state: 'open', head: side(branch, tip(branch), 919), base: side(base, tip(base)), body: null },
      ])
    } else {
      outputResponse(
        200,
        found && found.head.ref === branch && found.base.ref === base && query.get('state') === 'open' ? [found] : [],
      )
    }
  } else process.exit(92)
} else {
  if (config.noWrites) {
    appendFileSync(join(root, 'attempts.jsonl'), 'Unexpected fixture mutation\n')
    process.exit(98)
  }
  const action = /^appraise-fixture\/repositories\/418\/(push|open-pr)$/.exec(endpoint)?.[1]
  if (!action || output !== '--include' || flags.at(-2) !== '--input' || flags.at(-1) !== '-') process.exit(95)
  let raw = ''
  for await (const chunk of process.stdin) raw += chunk
  const { branch, base, expectedBase, expectedHead, local, operation } = JSON.parse(raw)
  if (
    !scope.test(branch) ||
    !scope.test(base) ||
    branch === base ||
    branch === 'main' ||
    !revision.test(expectedBase) ||
    !revision.test(local) ||
    (expectedHead !== null && !revision.test(expectedHead)) ||
    !digest.test(operation) ||
    (config.account ?? 42) !== 42
  )
    process.exit(96)
  appendFileSync(
    join(root, 'attempts.jsonl'),
    JSON.stringify({ action, branch, base, expectedBase, expectedHead, local, operation }) + '\n',
  )
  try {
    if (config.mode === 'hold') process.exit(1)
    if (config.mode === 'drift') git(['update-ref', ref(base), config.moveBase, expectedBase])
    const checks = 'start\nverify ' + ref(base) + ' ' + expectedBase + '\n'
    if (action === 'push') {
      if (expectedHead) git(['merge-base', '--is-ancestor', expectedHead, local])
      const update = expectedHead
        ? 'update ' + ref(branch) + ' ' + local + ' ' + expectedHead
        : 'create ' + ref(branch) + ' ' + local
      git(['update-ref', '--stdin'], checks + update + '\nprepare\ncommit\n')
    } else {
      if (expectedHead !== local) process.exit(97)
      git(['update-ref', '--stdin'], checks + 'verify ' + ref(branch) + ' ' + local + '\nprepare\ncommit\n')
      writeFileSync(
        join(root, 'open-pr.json'),
        JSON.stringify({
          number: 17,
          state: 'open',
          head: side(branch, local),
          base: side(base, expectedBase),
          body: '<!-- appraise-branch:' + operation + ' -->',
        }),
        { flag: 'wx', mode: 0o600 },
      )
    }
    if (config.mode === 'lost') process.exit(1)
    outputResponse(201, { accepted: true })
  } catch {
    outputResponse(409, { denied: true })
  }
}
