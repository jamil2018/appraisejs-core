import { expect, it } from 'vitest'

import { gitFailureReason } from './interrupted-step'

const lsRemote = 'Unable to observe the configured remote branch: Command failed: git ls-remote --exit-code origin'
const url = 'https://github.com/shop/tests.git/'

it.each([
  ['a wrong password', 'main', `fatal: Authentication failed for '${url}'`, 'AUTHENTICATION'],
  [
    'no saved sign-in',
    'main',
    `fatal: could not read Username for '${url}': terminal prompts disabled`,
    'AUTHENTICATION',
  ],
  [
    'an account without write access',
    'main',
    `remote: Permission to shop/tests.git denied to alice.\nfatal: unable to access '${url}': The requested URL returned error: 403`,
    'AUTHENTICATION',
  ],
  ['a refused SSH key', 'main', 'git@github.com: Permission denied (publickey).', 'AUTHENTICATION'],
  [
    'a private repository the account cannot see',
    'main',
    `remote: Repository not found.\nfatal: repository '${url}' not found`,
    'NOT_FOUND',
  ],
  [
    'no network, on a branch named after sign-in work',
    'refs/heads/fix-authentication',
    `fatal: unable to access '${url}': Could not resolve host: github.com`,
    'UNREACHABLE',
  ],
])('recognises %s', (_case, branch, stderr, reason) => {
  expect(gitFailureReason('PUSH_REMOTE', `${lsRemote} ${branch}\n${stderr}`)).toBe(reason)
})
