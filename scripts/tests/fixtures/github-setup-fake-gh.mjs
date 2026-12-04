#!/usr/bin/env node
import { appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const state = JSON.parse(readFileSync(join(import.meta.dirname, 'gh-state.json'), 'utf8'))
const args = process.argv.slice(2)
const endpoint = args[1]
appendFileSync(
  join(import.meta.dirname, 'gh-requests.jsonl'),
  JSON.stringify({
    args,
    overrideSeen: ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN'].some(name => Object.hasOwn(process.env, name)),
    promptsDisabled: process.env.GH_PROMPT_DISABLED === '1',
    cwd: process.cwd(),
  }) + '\n',
)
function fail(status) {
  process.stderr.write(`gh: fixture-only-diagnostic (HTTP ${status})\n`)
  process.exit(1)
}
if (args.length !== 8 || args[0] !== 'api' || args.slice(2, 7).join(' ') !== '--hostname github.com --method GET --jq')
  fail(500)
const account = state.account ?? 'octocat'
const base = state.base ?? 'a'.repeat(40)
const path = 'repos/' + (state.repository ?? 'fixture-org/receipt')
let record
if (endpoint === 'user') {
  if (state.mode === 'expired') fail(401)
  record = { id: state.accountId ?? 42, login: account }
} else if (endpoint === path) {
  if (state.mode === 'no-access') fail(404)
  if (state.mode === 'denied') fail(403)
  record = {
    id: state.repositoryId ?? 418,
    full_name: state.returnedRepository ?? path.slice(6),
    private: state.mode !== 'public',
    default_branch: 'main',
    push: state.mode !== 'read-only',
    archived: false,
    disabled: false,
  }
} else if (endpoint.startsWith(path + '/branches/')) {
  if (state.mode === 'empty-base') fail(409)
  const branch = decodeURIComponent(endpoint.slice((path + '/branches/').length))
  if (!['main', 'release/nightly'].includes(branch)) fail(404)
  record = { name: branch, sha: base }
} else fail(502)
process.stdout.write(JSON.stringify(record) + '\n')
