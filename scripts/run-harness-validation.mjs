import { fileURLToPath } from 'node:url'
import {
  collectGitChanges,
  createValidationPlan,
  createValidationSession,
  disposeValidationSession,
  executeValidationPlan,
  readValidationRegistry,
  verifyCiCoverage,
} from './lib/harness-validation.mjs'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const { values } = parseArgs({
  options: {
    ci: { type: 'boolean' },
    'pre-commit': { type: 'boolean' },
    'verify-ci': { type: 'boolean' },
    execute: { type: 'boolean' },
    base: { type: 'string' },
  },
})
const stage = values.ci ? 'ci' : values['pre-commit'] ? 'pre-commit' : 'local'
const registry = readValidationRegistry(root)
const changes = collectGitChanges(root, undefined, values.base)
const plan = createValidationPlan({ registry, changes, stage })

if (values['verify-ci']) {
  verifyCiCoverage(registry, readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8'), { root })
  if (!values.execute) {
    console.log('CI declarations verified. No workflow commands executed.')
    process.exit(0)
  }
}
const selection = {
  base: values.base,
  commands: plan.commands.map(command => command.id),
  filters: plan.commands.flatMap(command => command.filters ?? []),
  specs: plan.commands.flatMap(command => command.specs ?? []),
  isolated: plan.isolated,
}
if (!values.execute || !plan.commands.length) {
  const outcome = plan.commands.length ? 'planned' : plan.isolated.length ? 'skipped' : 'no-work'
  const status = values.execute ? 2 : 0
  const hint = outcome === 'no-work' ? 'Use --base <revision> to include committed changes.' : undefined
  console.log(JSON.stringify({ ...plan, ...selection, outcome, executed: false, status, events: [], hint }, null, 2))
  process.exit(status)
}
const session = createValidationSession({ root, registry })
try {
  const result = executeValidationPlan(plan, session)
  console.log(JSON.stringify({ ...selection, ...result, executed: result.events.length > 0 }, null, 2))
  process.exitCode = result.status
} finally {
  disposeValidationSession(session)
}
