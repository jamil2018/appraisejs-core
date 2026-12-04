import { lstat, opendir, realpath } from 'node:fs/promises'
import { basename, join } from 'node:path'

import { playwrightExportDirectory, playwrightWorkflowPath } from '@/lib/project-export/playwright-project'
import { runGit } from '@/lib/repository-collaboration/git-runner'
import { ServiceError } from '@/services/shared/errors'

const github = '.github'
const workflows = github + '/workflows'
const boundedEntries = 4096

const unavailable = () =>
  new ServiceError(
    'Use a registered local Git checkout at its repository root on a named branch with a committed base.',
    'CONFLICT',
    409,
  )

async function inspect(path: string) {
  try {
    const stat = await lstat(path, { bigint: true })
    const kind = stat.isDirectory() ? 'directory' : stat.isFile() ? 'file' : 'special'
    return {
      kind,
      identity: [stat.dev, stat.ino].map(String),
      stamp: [stat.mode, stat.size, stat.mtimeNs, stat.ctimeNs].map(String),
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

async function names(directory: string) {
  const entries: string[] = []
  for await (const entry of await opendir(directory)) {
    if (entries.length >= boundedEntries) {
      throw new ServiceError('The checkout has too many entries to review safely.', 'CONFLICT', 409)
    }
    entries.push(entry.name)
  }
  return entries.sort()
}

function relevant(path: string) {
  const key = path.toLowerCase()
  return (
    key === github ||
    key === workflows ||
    key.startsWith(workflows + '/') ||
    key === playwrightExportDirectory ||
    key.startsWith(playwrightExportDirectory + '/')
  )
}

const workflowName = (path: string) => /^\.github\/workflows\/[^/]+\.ya?ml$/i.test(path)

function isCollision(path: string) {
  const key = path.toLowerCase()
  if (key.startsWith(github + '/') && !path.startsWith(github + '/')) return true
  if (key.startsWith(workflows + '/') && !path.startsWith(workflows + '/')) return true
  return (
    key === github ||
    key === workflows ||
    key === playwrightExportDirectory ||
    key.startsWith(playwrightExportDirectory + '/') ||
    key === playwrightWorkflowPath ||
    key.startsWith(playwrightWorkflowPath + '/')
  )
}

/** Only refs, inventory names and filesystem metadata. No blobs, worktree contents, URLs or remote operations. */
export async function inspectCiCheckout(registeredPath: string) {
  try {
    if ((await realpath(registeredPath)) !== registeredPath) throw unavailable()
    const gitDir = join(registeredPath, '.git')
    const [root, git, headFile, indexFile, configFile, commondir] = await Promise.all([
      inspect(registeredPath),
      inspect(gitDir),
      inspect(join(gitDir, 'HEAD')),
      inspect(join(gitDir, 'index')),
      inspect(join(gitDir, 'config')),
      inspect(join(gitDir, 'commondir')),
    ])
    if (
      root?.kind !== 'directory' ||
      git?.kind !== 'directory' ||
      headFile?.kind !== 'file' ||
      (indexFile && indexFile.kind !== 'file') ||
      (configFile && configFile.kind !== 'file') ||
      commondir
    )
      throw unavailable()

    const [rootResult, head, ref] = await Promise.all([
      runGit(registeredPath, { kind: 'ci-review-root' }),
      runGit(registeredPath, { kind: 'ci-review-head' }),
      runGit(registeredPath, { kind: 'ci-review-branch' }),
    ])
    const commit = head.stdout.trim()
    const branch = ref.stdout.trim()
    if (
      rootResult.stdout.trim() !== registeredPath ||
      !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit) ||
      !branch.startsWith('refs/heads/')
    )
      throw unavailable()

    const [tree, index, roots] = await Promise.all([
      runGit(registeredPath, { kind: 'ci-review-tree', commit }),
      runGit(registeredPath, { kind: 'ci-review-index' }),
      names(registeredPath),
    ])
    const committed = tree.stdout.split('\0').filter(relevant).sort()
    const staged = index.stdout.split('\0').flatMap(entry => {
      const split = entry.indexOf('\t')
      const path = entry.slice(split + 1)
      return split >= 0 && relevant(path) ? [{ path, index: entry.slice(0, split) }] : []
    })
    const files = new Map<string, Awaited<ReturnType<typeof inspect>>>()
    const add = async (path: string) => {
      const entry = await inspect(join(registeredPath, path))
      if (!entry) throw new ServiceError('The checkout changed during review. Review it again.', 'CONFLICT', 409)
      files.set(path, entry)
      return entry
    }
    for (const path of roots.filter(relevant)) {
      const entry = await add(path)
      if (path !== github || entry.kind !== 'directory') continue
      const children = await names(join(registeredPath, github))
      for (const name of children.filter(name => name.toLowerCase() === 'workflows')) {
        const workflowDirectory = github + '/' + name
        const directory = await add(workflowDirectory)
        if (workflowDirectory !== workflows || directory.kind !== 'directory') continue
        for (const name of await names(join(registeredPath, workflows))) await add(workflows + '/' + name)
      }
    }
    const inventory = [...new Set([...committed, ...staged.map(entry => entry.path), ...files.keys()])].sort()
    const collisions = inventory.filter(path => {
      const observed = files.get(path)
      if (
        (path === github || path === workflows) &&
        observed?.kind === 'directory' &&
        !committed.includes(path) &&
        !staged.some(entry => entry.path === path)
      )
        return false
      return isCollision(path)
    })
    return {
      checkout: { repository: basename(registeredPath), path: registeredPath, commit, branch: branch.slice(11) },
      workflows: inventory.filter(workflowName),
      collisions,
      snapshot: {
        root: root.identity,
        git: git.identity,
        committed,
        staged,
        files: [...files],
      },
    }
  } catch (error) {
    if (error instanceof ServiceError) throw error
    throw unavailable()
  }
}
