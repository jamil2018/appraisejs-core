import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import YAML from 'yaml'

const requiredJobs = [
  'root-app',
  'unit-tests',
  'windows-providers',
  'verify-pair',
  'appraisejs-package',
  'create-appraisejs-package',
  'security-and-quality',
  'dependency-and-package-content',
]

function commandsFor(workflow, job) {
  return (workflow.jobs?.[job]?.steps ?? []).map(step => step.run).filter(command => typeof command === 'string')
}

function requireCommand(commands, command, message) {
  if (!commands.includes(command)) throw new Error(message ?? `Release CI is missing: ${command}`)
}

function validateRequiredJobs(workflow) {
  validateReleaseBranch(workflow)
  validateDefinedJobs(workflow)
  validateAggregateJobs(workflow)
}

function validateReleaseBranch(workflow) {
  for (const event of ['push', 'pull_request']) {
    if (!workflow.on?.[event]?.branches?.includes('appraise-1.0')) {
      throw new Error(`CI must run for ${event} on appraise-1.0.`)
    }
  }
}

function validateDefinedJobs(workflow) {
  const missingJob = requiredJobs.find(job => !workflow.jobs?.[job])
  if (missingJob) throw new Error(`Release CI is missing the ${missingJob} job.`)
}

function validateAggregateJobs(workflow) {
  const aggregateNeeds = workflow.jobs?.['release-check']?.needs ?? []
  const unrequiredJob = requiredJobs.find(job => !aggregateNeeds.includes(job))
  if (unrequiredJob) throw new Error(`Release check does not require ${unrequiredJob}.`)
}

function commandIndex(commands, command, error) {
  const index = commands.indexOf(command)
  if (index === -1) throw new Error(error)
  return index
}

function requireBefore(commands, first, second, error) {
  if (commandIndex(commands, first, error) > commandIndex(commands, second, error)) throw new Error(error)
}

function validateRootCommands(workflow) {
  const lint = workflow.jobs['root-app'].steps?.find(step => step.run === 'npm run lint -- --max-warnings=0')
  if (!lint || lint.if !== undefined || lint['continue-on-error']) {
    throw new Error('Root CI must fail on any ESLint warning.')
  }
  const commands = commandsFor(workflow, 'root-app')
  const harnessError =
    'Root CI must run the harness check after root/package dependency installation and before Prisma and validation gates.'
  requireBefore(commands, 'npm ci', 'npm run check:harness', harnessError)
  requireBefore(commands, 'npm --prefix packages/appraisejs ci', 'npm run check:harness', harnessError)
  requireBefore(commands, 'npm run check:harness', 'npx prisma generate', harnessError)
  requireBefore(
    commands,
    'npm --prefix packages/appraisejs ci',
    'npm run build',
    'Root CI must install appraisejs package dependencies before the aggregate build.',
  )
}

function validateUnitTestShards(workflow) {
  const shards = String(workflow.jobs['unit-tests'].strategy?.matrix?.shard)
  if (shards !== '1,2,3') throw new Error('Unit test CI must run shards 1, 2 and 3.')
  requireBefore(
    commandsFor(workflow, 'unit-tests'),
    'npx playwright install --with-deps chromium',
    'npm run validate:unit -- --shard=${{ matrix.shard }}/3',
    'Unit test CI must install Chromium and then run every shard of the unit suite.',
  )
}

function validatePackageCommands(workflow) {
  const commands = commandsFor(workflow, 'create-appraisejs-package')
  if (commands[0] !== 'npm ci')
    throw new Error('create-appraisejs CI must install root dependencies before preparing the canonical root template.')
  for (const command of ['npm --prefix packages/create-appraisejs ci', 'npm --prefix packages/create-appraisejs test'])
    requireCommand(commands, command)
  requireBefore(
    commands,
    'npm --prefix packages/create-appraisejs run build',
    'npm --prefix packages/create-appraisejs run test:e2e',
    'Scaffold CI must prepare the template before testing generated projects.',
  )
}

function validateSecurityCommands(workflow) {
  const commands = commandsFor(workflow, 'security-and-quality')
  const packageInstallIndex = commands.indexOf('npm --prefix packages/appraisejs ci')
  const mcpHttpCheckIndex = commands.indexOf('npm run release:check:mcp-http')
  if (packageInstallIndex === -1 || mcpHttpCheckIndex === -1 || packageInstallIndex > mcpHttpCheckIndex) {
    throw new Error('Security CI must install appraisejs package dependencies before running MCP HTTP checks.')
  }
  requireCommand(
    commands,
    'npm run release:check:capsule-cutover',
    'Security CI must enforce the capsule-only cutover guard.',
  )
  requireCommand(
    commands,
    `npm run quality:ratchet -- --base "origin/\${{ github.base_ref || 'appraise-1.0' }}"`,
    'Security CI must compare against the pull request base or appraise-1.0.',
  )
}

function validateDependabot(dependabot) {
  const npmDirectories = dependabot.updates
    .filter(update => update['package-ecosystem'] === 'npm')
    .map(update => update.directory)
  for (const directory of ['/', '/packages/appraisejs', '/packages/create-appraisejs']) {
    if (!npmDirectories.includes(directory)) throw new Error(`Dependabot does not cover ${directory}.`)
  }
}

export function validateReleaseCiWorkflow(workflow, dependabot) {
  if (workflow.env?.NODE_VERSION !== 22) {
    throw new Error('Release CI must use Node 22, the documented release runtime.')
  }
  validateRequiredJobs(workflow)
  validateRootCommands(workflow)
  validateUnitTestShards(workflow)
  validatePackageCommands(workflow)
  validateSecurityCommands(workflow)
  validateDependabot(dependabot)
  validateArchiveJobs(workflow.jobs)
}

function requireBlocking(entry, description) {
  if (!entry || entry.if !== undefined || entry['continue-on-error'])
    throw new Error('Missing, conditional or optional ' + description)
}

function validateArchiveJobs(jobs) {
  for (const name of requiredJobs) requireBlocking(jobs[name], 'job: ' + name)
  const verify = jobs['verify-pair']
  for (const name of ['appraisejs-package', 'create-appraisejs-package']) {
    if (!verify.needs.includes(name)) throw new Error('Missing producer: ' + name)
    requireBlocking(
      jobs[name].steps.find(step => step.run?.includes('npm pack --ignore-scripts --json')),
      'archive: ' + name,
    )
  }
  requireBlocking(
    verify.steps.find(step => step.run === 'npm run release:check:packages -- --pair pair'),
    'archive inspection',
  )
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const workflow = YAML.parse(await readFile('.github/workflows/ci.yml', 'utf8'))
  const dependabot = YAML.parse(await readFile('.github/dependabot.yml', 'utf8'))
  validateReleaseCiWorkflow(workflow, dependabot)
  console.log('Release CI and dependency-update configuration are structurally complete.')
}
