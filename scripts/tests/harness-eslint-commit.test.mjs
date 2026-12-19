import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const runner = fileURLToPath(new URL('../run-eslint-commit.mjs', import.meta.url))

test('the installed hook command requires lint before Fallow and React Doctor', () => {
  const { scripts } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))
  assert.equal(scripts['quality:lint:commit'], 'node scripts/run-eslint-commit.mjs')
  assert.equal(
    scripts['quality:pre-commit'],
    'npm run quality:lint:commit && npm run quality:fallow:commit && npm run quality:react-doctor:commit',
  )
})

test('commit lint rejects staged warnings and errors without reading unstaged fixes or edits', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'appraise-commit-lint-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', args, { cwd })
  const check = () => spawnSync(process.execPath, [runner], { cwd, encoding: 'utf8' })
  git('init', '-q')
  writeFileSync(
    join(cwd, 'eslint.config.mjs'),
    `export default [
    { ignores: ['ignored.js'] },
    { rules: { 'no-unused-vars': 'warn', 'no-debugger': 'error' } }
  ]`,
  )
  const name = 'staged [copy].js'
  const file = join(cwd, name)
  writeFileSync(file, 'const unused = 1')
  git('add', '--', name)
  writeFileSync(file, 'export const used = 1')
  const warning = check()
  assert.equal(warning.status, 1, warning.stderr)
  assert.match(warning.stderr, /no-unused-vars/)
  assert.equal(git('show', ':' + name).toString(), 'const unused = 1')
  assert.equal(readFileSync(file, 'utf8'), 'export const used = 1')

  writeFileSync(join(cwd, 'ignored.js'), 'debugger')
  git('add', '--', name, 'ignored.js')
  writeFileSync(file, 'debugger')
  const clean = check()
  assert.equal(clean.status, 0, clean.stderr)
  git('add', '--', name)
  const error = check()
  assert.equal(error.status, 1, error.stderr)
  assert.match(error.stderr, /no-debugger/)
})
