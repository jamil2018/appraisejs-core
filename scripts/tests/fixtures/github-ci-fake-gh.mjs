#!/usr/bin/env node
import { appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const directory = import.meta.dirname
const settings = JSON.parse(readFileSync(join(directory, 'gh-fixture.json'), 'utf8'))
const local = new URL(settings.provider)
if (local.protocol !== 'http:' || local.hostname !== '127.0.0.1' || local.pathname !== '/') process.exit(99)
const [command, path, hostnameFlag, host, methodFlag, method, output, ...flags] = process.argv.slice(2)
const valid =
  command === 'api' &&
  path &&
  /^(?:user|repos\/fixture-org\/receipt|repositories\/418)(?:$|\/|\?)/.test(path) &&
  !path.includes('..') &&
  hostnameFlag === '--hostname' &&
  host === 'github.com' &&
  methodFlag === '--method' &&
  ['GET', 'POST'].includes(method) &&
  (output === '--include' || (output === '--jq' && method === 'GET' && flags.length === 1))
if (!valid) process.exit(97)
const unexpectedEnvironment = ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_DEBUG', 'GH_REPO'].some(key => key in process.env)
appendFileSync(
  join(directory, 'cli-calls.jsonl'),
  JSON.stringify({
    path,
    method,
    output,
    unexpectedEnvironment,
    promptsDisabled: process.env.GH_PROMPT_DISABLED === '1',
  }) + '\n',
)
if (unexpectedEnvironment || process.env.GH_PROMPT_DISABLED !== '1') process.exit(96)
if (method === 'POST' && (output !== '--include' || flags.at(-2) !== '--input' || flags.at(-1) !== '-'))
  process.exit(95)

let status = 200
let payload
if (path === 'user') {
  payload = { id: settings.accountId ?? 42, login: settings.login ?? 'octocat' }
} else {
  let bytes
  if (method === 'POST') {
    const chunks = []
    for await (const chunk of process.stdin) chunks.push(chunk)
    bytes = Buffer.concat(chunks)
  }
  try {
    const response = await fetch(new URL('/' + path, local), {
      method,
      redirect: 'error',
      headers: { 'x-appraise-fixture': 'cli' },
      body: bytes,
    })
    status = response.status
    payload = await response.json()
    if (status === 200 && output === '--jq' && path === 'repos/fixture-org/receipt') {
      const { id, full_name, private: visibility, default_branch, permissions, archived, disabled } = payload
      payload = { id, full_name, private: visibility, default_branch, push: permissions.push, archived, disabled }
    }
  } catch {
    process.stderr.write('fixture-only-diagnostic\n')
    process.exit(1)
  }
}
if (output === '--include') {
  process.stdout.write('HTTP/2.0 ' + status + ' Fixture\r\n')
  if (path === 'user' && settings.scopes !== null)
    process.stdout.write('X-OAuth-Scopes: ' + (settings.scopes ?? 'repo, workflow') + '\r\n')
  process.stdout.write('\r\n')
}
process.stdout.write(JSON.stringify(payload) + '\n')
if (status >= 400) process.exitCode = 1
