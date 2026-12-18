import fs from 'node:fs'
import { spawnSync } from 'node:child_process'

function probe(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: 10_000 })
  return { available: result.status === 0, status: result.status, error: result.error?.code ?? null }
}
function installedVersion(file) {
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).version : null
}
function inspectDependencies(directory) {
  const lock = JSON.parse(fs.readFileSync(directory + '/package-lock.json', 'utf8')).packages
  const dependencies = { ...lock[''].dependencies, ...lock[''].devDependencies }
  const mismatches = []
  for (const name of Object.keys(dependencies)) {
    const key = 'node_modules/' + name
    const file = directory + '/' + key + '/package.json'
    const actual = installedVersion(file)
    const expected = lock[key]?.version
    if (actual !== expected) mismatches.push({ name, expected, actual })
  }
  return { directory, mismatches }
}
const installations = ['.', 'packages/appraisejs', 'packages/create-appraisejs'].map(inspectDependencies)
const status = spawnSync('git', ['status', '--porcelain=v1', '-z'], { encoding: 'utf8', timeout: 10_000 })
console.log(
  JSON.stringify(
    {
      version: 1,
      node: {
        version: process.version,
        supported:
          Number(process.versions.node.split('.')[0]) > 20 ||
          (Number(process.versions.node.split('.')[0]) === 20 && Number(process.versions.node.split('.')[1]) >= 19),
      },
      dependencies: {
        installed: installations.every(item => !item.mismatches.length),
        installations,
        npm: probe('npm', ['--version']),
      },
      git: { available: status.status === 0, clean: status.status === 0 ? status.stdout.length === 0 : null },
      skills: ['swarm-orchestrator', 'graphify'].map(name => ({
        name,
        present: fs.existsSync(`.agents/skills/${name}/SKILL.md`),
      })),
      browser: {
        packagePresent: fs.existsSync('node_modules/@playwright/test'),
        liveSession: 'unknown',
        reason: 'CLI cannot verify host browser plugin/session capabilities',
      },
      hostSelection: {
        configured: fs.existsSync('.codex/config.toml'),
        effectiveRole: 'unverified',
        effectiveModel: 'unverified',
        effectiveSandbox: 'unverified',
        reason: 'Supply host capability evidence to selection adapter; static files are not runtime proof',
      },
    },
    null,
    2,
  ),
)
