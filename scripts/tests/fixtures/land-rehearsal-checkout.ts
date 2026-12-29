import { execFileSync } from 'node:child_process'
import { mkdir, realpath, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import type { CollaborationRecord } from '@/lib/repository-collaboration/contracts'
import { buildCollaborationSnapshotFiles } from '@/lib/repository-collaboration/snapshot'

type Mode = 'clean' | 'mask' | 'foreign' | 'locator'
const owner = 'land-receipt-fixture'

function scenario(title: string, version: number, expectedTitle: string): CollaborationRecord {
  return {
    format: 'appraise.repository-collaboration/v1',
    portableProjectId: owner,
    portableId: 'receipt-case',
    kind: 'test-case',
    version,
    archived: false,
    payload: {
      title,
      description: 'Synthetic read-only receipt title check',
      flowBlocks: [],
      tagPortableIds: [],
      steps: [
        {
          portableId: 'receipt-title-step',
          flowNodeId: null,
          order: 0,
          keyword: 'Then',
          gherkinStep: 'the receipt title is exact',
          label: 'Verify receipt title',
          icon: 'VALIDATION',
          invocation: {
            step: { id: 'fixture.assert-title', version: '1', definitionHash: 'sha256:' + '1'.repeat(64) },
            inputs: { expectedTitle },
          },
          parameters: [],
        },
      ],
    },
  }
}

function records(label: string, version: number, mode: Mode, mask: boolean): CollaborationRecord[] {
  if (mode !== 'locator') return [scenario(label, version, mask ? 'LOCAL-999' : 'LOCAL-123')]
  const shared = { format: 'appraise.repository-collaboration/v1' as const, portableProjectId: owner, archived: false }
  return [
    {
      ...shared,
      version: 1,
      kind: 'module',
      portableId: 'checkout',
      payload: { name: 'Checkout', parentPortableId: null },
    },
    {
      ...shared,
      version: 1,
      kind: 'locator-group',
      portableId: 'receipt',
      payload: { name: 'Receipt', route: '/receipt', modulePortableId: 'checkout' },
    },
    {
      ...shared,
      version,
      kind: 'locator',
      portableId: 'receipt-heading',
      payload: { name: label, value: '#receipt-title', locatorGroupPortableId: 'receipt' },
    },
  ]
}

export async function landRehearsalCheckout(home: string, mode: Mode = 'clean') {
  home = await realpath(home)
  const checkout = join(home, 'checkout')
  const bare = join(home, 'bare.git')
  await mkdir(checkout)
  const execute = (directory: string, args: string[]) =>
    execFileSync('/usr/bin/git', ['-C', directory, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        NODE_ENV: 'test',
        PATH: '/usr/bin:/bin',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_TERMINAL_PROMPT: '0',
        GIT_ALLOW_PROTOCOL: 'file',
        GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z',
        GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z',
      },
    }).trim()
  const git = (...args: string[]) => execute(checkout, args)
  git('init', '-qb', 'main')
  const commit = async (title: string, version: number, mask = false) => {
    const snapshot = buildCollaborationSnapshotFiles(records(title, version, mode, mask))
    for (const [file, bytes] of snapshot.files) {
      const name = join(checkout, 'appraise', 'collaboration', file)
      await mkdir(dirname(name), { recursive: true })
      await writeFile(name, bytes)
    }
    git('add', '--all')
    git(
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.invalid',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'core.hooksPath=/dev/null',
      'commit',
      '-qm',
      title,
    )
    return git('rev-parse', 'HEAD')
  }
  await writeFile(join(checkout, 'README.md'), 'Disposable synthetic receipt project\n')
  await writeFile(join(checkout, '.gitignore'), 'ignored-fixture.txt\n')
  const ancestor = await commit('Original receipt check', 1)
  if (mode === 'foreign') await writeFile(join(checkout, 'README.md'), 'Base also edited a foreign file\n')
  const base = await commit('Base receipt label', 2)
  const movedBase = await commit('New base receipt label', 3)
  git('switch', '-qc', 'feature/receipt', ancestor)
  const head = await commit('Feature receipt label', 2, mode === 'mask')
  await mkdir(bare)
  execute(bare, ['init', '--bare', '-q'])
  git(
    '-c',
    'core.hooksPath=/dev/null',
    'push',
    '-q',
    bare,
    base + ':refs/heads/main',
    head + ':refs/heads/feature/receipt',
    movedBase + ':refs/heads/fixture-moved-base',
  )
  git('config', '--local', 'remote.origin.url', 'https://github.com/fixture-org/receipt.git')
  const sentinel = join(home, 'hook-ran')
  await writeFile(join(checkout, '.git', 'hooks', 'post-checkout'), "#!/bin/sh\ntouch '" + sentinel + "'\n", {
    mode: 0o700,
  })
  const observation = {
    projectId: 'fixture-project',
    checkoutIdentity: 'path:' + checkout,
    bindingId: 'fixture-binding',
    portableProjectId: owner,
    accountId: 42,
    repositoryId: 418,
    pull: 33,
    repo: 'fixture-org/receipt',
    head,
    base,
    headRef: 'feature/receipt',
    baseRef: 'main',
    branchReview: 'a'.repeat(64),
  }
  await writeFile(join(home, 'branch-fixture.json'), JSON.stringify({ bare, noWrites: true }))
  await writeFile(
    join(home, 'open-pr.json'),
    JSON.stringify({
      number: 33,
      state: 'open',
      head: { ref: 'feature/receipt', sha: head, repo: { id: 418 } },
      base: { ref: 'main', sha: base, repo: { id: 418 } },
      body: null,
    }),
  )
  return { checkout, bare, git, head, base, movedBase, ancestor, sentinel, observation }
}
