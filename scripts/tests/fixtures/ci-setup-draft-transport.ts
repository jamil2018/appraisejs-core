import { spawnSync } from 'node:child_process'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'

import {
  playwrightExportDirectory,
  playwrightProjectFingerprint,
  playwrightWorkflowPath,
} from '@/lib/project-export/playwright-project'
import type { CiSetupDraftReceipt, CiSetupDraftTransport } from '@/services/coordinator/ci-setup-pr'
import { ServiceError } from '@/services/shared/errors'

const oid = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const operationHash = /^[0-9a-f]{64}$/
const gitAuthor = {
  GIT_AUTHOR_NAME: 'Appraise test fixture',
  GIT_AUTHOR_EMAIL: 'ci-setup@example.invalid',
  GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z',
  GIT_COMMITTER_NAME: 'Appraise test fixture',
  GIT_COMMITTER_EMAIL: 'ci-setup@example.invalid',
  GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z',
}
const conflict = (reason: string) =>
  new ServiceError('The disposable CI draft could not be created.', 'CONFLICT', 409, { reason })

/** Disposable integration adapter. No transport networking, checkout, normal-index change, or real PR. */
export async function localFixtureDraftTransport(
  checkout: string,
  controls: { beforePublish?: () => void; afterPublish?: (receipt: CiSetupDraftReceipt) => void } = {},
): Promise<CiSetupDraftTransport> {
  if (
    (await realpath(checkout)) !== checkout ||
    !basename(checkout).startsWith('ci-draft-transaction-') ||
    !checkout.startsWith((await realpath(tmpdir())) + '/')
  )
    throw new Error('Disposable setup checkout required.')

  const git = (args: string[], input?: string, indexPath?: string) => {
    const child = spawnSync(
      'git',
      ['--no-optional-locks', '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgSign=false', ...args],
      {
        cwd: checkout,
        input,
        encoding: 'utf8',
        env: {
          NODE_ENV: 'test',
          PATH: process.env.PATH,
          GIT_CONFIG_GLOBAL: '/dev/null',
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_NO_LAZY_FETCH: '1',
          GIT_NO_REPLACE_OBJECTS: '1',
          GIT_TERMINAL_PROMPT: '0',
          GIT_ALLOW_PROTOCOL: '',
          ...gitAuthor,
          ...(indexPath ? { GIT_INDEX_FILE: indexPath } : {}),
        },
        timeout: 10_000,
        maxBuffer: 1024 * 1024,
      },
    )
    if (child.error) throw child.error
    return { status: child.status, stdout: child.stdout.trim() }
  }
  const requireGit = (args: string[], input?: string, indexPath?: string) => {
    const result = git(args, input, indexPath)
    if (result.status !== 0) throw conflict('FIXTURE_GIT_OPERATION_REFUSED')
    return result.stdout
  }
  const resolveRef = (ref: string) => {
    const result = git(['rev-parse', '--verify', '--quiet', ref])
    if (result.status === 1) return null
    if (result.status !== 0 || !oid.test(result.stdout)) throw conflict('FIXTURE_GIT_REF_UNREADABLE')
    return result.stdout
  }

  return {
    async createDraft(intent, recheck) {
      if (
        intent.checkoutPath !== checkout ||
        !oid.test(intent.baseCommit) ||
        !operationHash.test(intent.operationId) ||
        playwrightProjectFingerprint(intent.files) !== intent.exportFingerprint
      )
        throw conflict('FIXTURE_REVIEW_BINDING_MISMATCH')
      const baseRef = 'refs/heads/' + intent.baseBranch
      requireGit(['check-ref-format', baseRef])
      const branch = 'appraise/ci-setup/' + intent.operationId
      const branchRef = 'refs/heads/' + branch
      const draftRef = 'refs/appraise-test/draft-prs/' + intent.operationId
      const readDraft = () => {
        const stored = resolveRef(draftRef)
        const branchCommit = resolveRef(branchRef)
        if (!stored && !branchCommit) return null
        if (!stored || !branchCommit) throw conflict('FIXTURE_SETUP_BRANCH_CONFLICT')
        const receipt: CiSetupDraftReceipt = {
          operationId: intent.operationId,
          draftId: 'fixture-draft:' + intent.operationId,
          branch,
          baseBranch: intent.baseBranch,
          baseCommit: intent.baseCommit,
          commit: branchCommit,
          status: 'draft',
        }
        if (requireGit(['cat-file', 'blob', stored]) !== JSON.stringify(receipt))
          throw conflict('FIXTURE_SETUP_BRANCH_CONFLICT')
        return receipt
      }

      if (resolveRef(baseRef) !== intent.baseCommit) throw conflict('FIXTURE_STALE_BASE')
      const prior = readDraft()
      if (prior) return prior

      const scratch = await mkdtemp(join(tmpdir(), 'ci-draft-index-'))
      try {
        const index = join(scratch, 'index')
        requireGit(['read-tree', intent.baseCommit], undefined, index)
        for (const [path, contents] of [...intent.files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
          if (
            path !== playwrightWorkflowPath &&
            (!path.startsWith(playwrightExportDirectory + '/') ||
              path
                .split('/')
                .some(segment => !/^[a-zA-Z0-9._-]+$/.test(segment) || segment === '..' || segment === '.'))
          )
            throw conflict('FIXTURE_UNAPPROVED_PATH')
          const blob = requireGit(['hash-object', '-w', '--stdin'], contents)
          requireGit(['update-index', '--add', '--cacheinfo', '100644,' + blob + ',' + path], undefined, index)
        }
        const tree = requireGit(['write-tree'], undefined, index)
        const commit = requireGit(
          ['commit-tree', tree, '-p', intent.baseCommit],
          'Add reviewed Appraise Playwright CI\n',
        )
        const receipt: CiSetupDraftReceipt = {
          operationId: intent.operationId,
          draftId: 'fixture-draft:' + intent.operationId,
          branch,
          baseBranch: intent.baseBranch,
          baseCommit: intent.baseCommit,
          commit,
          status: 'draft',
        }
        const receiptObject = requireGit(['hash-object', '-w', '--stdin'], JSON.stringify(receipt))
        await recheck()
        controls.beforePublish?.()
        const updates = [
          'start',
          'verify ' + baseRef + ' ' + intent.baseCommit,
          'create ' + branchRef + ' ' + commit,
          'create ' + draftRef + ' ' + receiptObject,
          'prepare',
          'commit',
          '',
        ].join('\n')
        if (git(['update-ref', '--stdin'], updates).status !== 0) {
          if (resolveRef(baseRef) !== intent.baseCommit) throw conflict('FIXTURE_STALE_BASE')
          const completed = readDraft()
          if (completed) return completed
          throw conflict('FIXTURE_REF_TRANSACTION_REFUSED')
        }
        controls.afterPublish?.(receipt)
        return receipt
      } finally {
        await rm(scratch, { recursive: true, force: true })
      }
    },
  }
}
