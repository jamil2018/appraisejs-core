import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

test('prepare skips scaffold hooks without a worktree and configures an initialized app', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'appraise-git-prepare-'))
  try {
    const script = path.join(root, 'scripts', 'configure-git-line-endings.mjs')
    mkdirSync(path.dirname(script))
    copyFileSync(new URL('../configure-git-line-endings.mjs', import.meta.url), script)
    const configure = () =>
      execFileSync(process.execPath, [script, '--install-hook'], {
        cwd: root,
        encoding: 'utf8',
        env: { ...process.env, SKIP_INSTALL_SIMPLE_GIT_HOOKS: '0' },
      })
    assert.match(configure(), /skipping git line-ending/)
    assert.equal(existsSync(path.join(root, '.git')), false)
    mkdirSync(path.join(root, '.git', 'hooks'), { recursive: true })
    assert.match(configure(), /skipping git line-ending/)
    assert.equal(existsSync(path.join(root, '.git', 'hooks', 'pre-commit')), false)
    execFileSync('git', ['init', '--quiet'], { cwd: root })
    assert.match(configure(), /Linked local git config/)
    const hook = path.join(root, '.git', 'hooks', 'pre-commit')
    assert.equal(readFileSync(hook, 'utf8'), '#!/bin/sh\nexec npm run quality:pre-commit\n')
    assert.ok(statSync(hook).mode & 0o100)
    writeFileSync(hook, '#!/bin/sh\nexit 0\n')
    configure()
    assert.equal(readFileSync(hook, 'utf8'), '#!/bin/sh\nexit 0\n')
    rmSync(hook)
    execFileSync('git', ['config', '--local', 'core.hooksPath', 'custom-hooks'], { cwd: root })
    configure()
    assert.equal(existsSync(hook), false)
    assert.equal(existsSync(path.join(root, 'custom-hooks')), false)
    const include = execFileSync('git', ['config', '--local', '--get', 'include.path'], {
      cwd: root,
      encoding: 'utf8',
    })
    assert.equal(include.trim(), '../.gitconfig.appraise')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
