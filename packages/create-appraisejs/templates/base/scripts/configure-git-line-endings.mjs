#!/usr/bin/env node
/**
 * Applies repo line-ending policy to the local clone so `git diff` matches
 * .gitattributes / EditorConfig / Prettier (LF everywhere).
 *
 * Usage:
 *   node scripts/configure-git-line-endings.mjs
 *   node scripts/configure-git-line-endings.mjs --renormalize
 */

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const repoRoot = join(scriptDir, '..')
const gitConfigInclude = '../.gitconfig.appraise'
const quiet = process.argv.includes('--quiet')

function log(message) {
  if (!quiet) {
    console.log(message)
  }
}

function runGit(args, options = {}) {
  const stdio = options.stdio ?? ['pipe', 'pipe', 'pipe']
  const result = execFileSync('git', args, {
    cwd: repoRoot,
    encoding: 'utf8',
    stdio,
    ...options,
  })

  if (stdio !== 'inherit' && result != null) {
    return String(result).trim()
  }

  return ''
}

function isGitRepository() {
  if (!existsSync(join(repoRoot, '.git'))) return false
  try {
    // A scaffold install may have a hooks directory without a Git worktree.
    return runGit(['rev-parse', '--is-inside-work-tree', '--show-prefix']) === 'true'
  } catch {
    return false
  }
}

function getLocalConfig(key) {
  try {
    return runGit(['config', '--local', '--get', key])
  } catch {
    return null
  }
}

function setLocalConfig(key, value) {
  runGit(['config', '--local', key, value], { stdio: 'inherit' })
}

function ensureGitInclude() {
  const current = getLocalConfig('include.path')
  if (current === gitConfigInclude) {
    return false
  }

  setLocalConfig('include.path', gitConfigInclude)
  log(`Linked local git config: include.path = ${gitConfigInclude}`)
  return true
}

function installProjectHook() {
  if (process.env.SKIP_INSTALL_SIMPLE_GIT_HOOKS === '1') return
  // Honor inherited or global hook configuration as well as this checkout's settings.
  try {
    runGit(['config', '--get', 'core.hooksPath'])
    return
  } catch (error) {
    if (error.status !== 1) throw error
  }
  const path = resolve(repoRoot, runGit(['rev-parse', '--git-path', 'hooks/pre-commit']))
  mkdirSync(dirname(path), { recursive: true })
  try {
    writeFileSync(path, '#!/bin/sh\nexec npm run quality:pre-commit\n', { flag: 'wx', mode: 0o755 })
    log('Installed the AppraiseJS pre-commit hook.')
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
  }
}

function main() {
  if (!isGitRepository()) {
    log('Not a git repository; skipping git line-ending configuration.')
    return
  }

  const updatedInclude = ensureGitInclude()

  if (!updatedInclude && !quiet) {
    log('Git line-ending settings already use .gitconfig.appraise (LF, autocrlf=false).')
  }

  if (process.argv.includes('--install-hook')) installProjectHook()

  if (process.argv.includes('--renormalize')) {
    log('Staging removals so renormalize does not fail on deleted tracked paths...')
    runGit(['add', '-u'], { stdio: 'inherit' })
    log('Renormalizing line endings in the index (may update staged content)...')
    runGit(['add', '--renormalize', '.'], { stdio: 'inherit' })
    log('Renormalize complete. Review with: git status')
  }
}

main()
