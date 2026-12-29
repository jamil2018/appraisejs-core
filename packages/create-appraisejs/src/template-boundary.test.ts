import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { shouldExcludePreparedConfigPath } from '../scripts/template-config-filter.js'
import { isRepoOnlyTemplatePath, REPO_ONLY_TEMPLATE_SCRIPT_NAMES } from './template-boundary.js'

describe('isRepoOnlyTemplatePath', () => {
  it('excludes swarm orchestration assets from generated scaffolds', () => {
    expect(isRepoOnlyTemplatePath('scripts/release/candidate.mjs')).toBe(true)
    expect(isRepoOnlyTemplatePath('scripts/release/scaffold.py')).toBe(true)
    expect(isRepoOnlyTemplatePath('.agents/skills/swarm-orchestrator/SKILL.md')).toBe(true)
    expect(isRepoOnlyTemplatePath('.codex/agents/judge.toml')).toBe(true)
    expect(isRepoOnlyTemplatePath('config/development-harness/model-catalog.json')).toBe(true)
    expect(isRepoOnlyTemplatePath('scripts/lib/harness-learning.mjs')).toBe(true)
    expect(isRepoOnlyTemplatePath('scripts/check-swarm-harness.mjs')).toBe(true)
    expect(isRepoOnlyTemplatePath('scripts/record-swarm-run.mjs')).toBe(true)
    expect(isRepoOnlyTemplatePath('scripts/record-swarm-route.mjs')).toBe(true)
    expect(isRepoOnlyTemplatePath('scripts/update-swarm-evolution.mjs')).toBe(true)
    expect(isRepoOnlyTemplatePath('scripts/swarm-ledger.mjs')).toBe(true)
    expect(isRepoOnlyTemplatePath('scripts/lib/swarm-cli.mjs')).toBe(true)
    expect(isRepoOnlyTemplatePath('scripts/lib/swarm-ledger-lock.mjs')).toBe(true)
    expect(isRepoOnlyTemplatePath('scripts/lib/swarm-ledger-store.mjs')).toBe(true)
    expect(isRepoOnlyTemplatePath('scripts/lib/toml-validator.mjs')).toBe(true)
    expect(isRepoOnlyTemplatePath('scripts/tests/swarm-evolution.test.mjs')).toBe(true)
  })

  it('excludes repository qualification targets and CI fixtures', () => {
    expect(isRepoOnlyTemplatePath('scripts/fixtures/qualification-targets')).toBe(true)
    expect(
      isRepoOnlyTemplatePath('scripts\\fixtures\\qualification-targets\\protected-checkout\\runtime-auth.mjs'),
    ).toBe(true)
    expect(isRepoOnlyTemplatePath('scripts/fixtures/ci-missing-harness.yml')).toBe(true)
  })

  it('keeps project-owned runtime scripts available', () => {
    expect(isRepoOnlyTemplatePath('scripts/check-agent-harness.mjs')).toBe(false)
    expect(isRepoOnlyTemplatePath('scripts/sync-step-definitions.ts')).toBe(false)
    expect(isRepoOnlyTemplatePath('scripts/lib/database-compatibility.mjs')).toBe(false)
    expect(isRepoOnlyTemplatePath('scripts/migrate-compatible.mjs')).toBe(false)
  })
})

describe('prepared scaffold manifest', () => {
  const readJson = (file: string) =>
    JSON.parse(readFileSync(new URL(`../templates/base/${file}`, import.meta.url), 'utf8'))

  it('has no command that runs a file or tool the scaffold does not contain', () => {
    const { scripts, dependencies, devDependencies } = readJson('package.json')
    const template = fileURLToPath(new URL('../templates/base/', import.meta.url))
    const missing = Object.entries(scripts as Record<string, string>).filter(([, command]) =>
      [...command.matchAll(/(?:^|\s)((?:\.\/)?(?:scripts|e2e)\/\S+)/g)].some(
        ([, file]) => !existsSync(path.join(template, file)),
      ),
    )
    expect(missing).toEqual([])
    expect({ ...dependencies, ...devDependencies }).not.toHaveProperty('vitest')
  })

  it('keeps the lockfile in step with the manifest', () => {
    const { dependencies, devDependencies } = readJson('package.json')
    const root = readJson('package-lock.json').packages['']
    expect(root.dependencies).toEqual(dependencies)
    expect(root.devDependencies).toEqual(devDependencies)
  })
})

describe('REPO_ONLY_TEMPLATE_SCRIPT_NAMES', () => {
  it('does not expose swarm administration commands from generated projects', () => {
    expect([...REPO_ONLY_TEMPLATE_SCRIPT_NAMES]).toEqual(
      expect.arrayContaining([
        'check:swarm-harness',
        'swarm:record',
        'swarm:route',
        'swarm:evolve',
        'swarm:ledger',
        'test:swarm-harness',
        'harness:learn',
        'harness:validate',
      ]),
    )
  })
})

describe('prepared config boundary', () => {
  it.each([
    'cache.db',
    'nested/node_modules/private.json',
    'cache.tsbuildinfo',
    '.DS_Store',
    'graphify-out/graph.json',
    'development-harness/model-catalog.json',
  ])('excludes %s while composing global and repository-only policies', file => {
    expect(shouldExcludePreparedConfigPath(file)).toBe(true)
  })
  it('retains public app configuration', () => {
    expect(shouldExcludePreparedConfigPath('fallow-baseline-root.json')).toBe(false)
  })
})
