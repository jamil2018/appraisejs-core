import { createHash } from 'node:crypto'
import { accessSync, constants, lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

const maxFiles = 40000
const maxBytes = 1536 * 1024 * 1024
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const byPath = (a, b) => (a < b ? -1 : a === b ? 0 : 1)
const binaryVariables = [
  'NODE_OPTIONS',
  'NODE_PATH',
  'NODE_PRESERVE_SYMLINKS',
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
  'NPM_CONFIG_SCRIPT_SHELL',
  'npm_config_script_shell',
  'PRISMA_QUERY_ENGINE_LIBRARY',
  'PRISMA_QUERY_ENGINE_BINARY',
]

function fail(code, counts) {
  throw Object.assign(new Error(code), { code, counts })
}

function executable(name) {
  for (const directory of (process.env.PATH ?? '').split(delimiter)) {
    if (!isAbsolute(directory)) fail('INSTALLED_LAUNCHER_RESOLUTION_OVERRIDES')
    const candidate = join(directory, name)
    try {
      accessSync(candidate, constants.X_OK)
      const path = realpathSync(candidate)
      if (lstatSync(path).isFile()) return path
    } catch {
      // PATH resolution continues at the next entry.
    }
  }
  throw new Error('Installed launcher executable unavailable')
}

export function measureInstalledLauncher(root, build) {
  if (process.platform !== 'linux' || realpathSync(root) !== root || build !== join(root, '.next'))
    fail('INSTALLED_LAUNCHER_LAYOUT_UNAVAILABLE')
  if (process.execArgv.length || binaryVariables.some(key => process.env[key]))
    fail('INSTALLED_LAUNCHER_RESOLUTION_OVERRIDES')

  const files = new Map()
  const resolved = new Map()
  let dependencyDirectoryCount = 0
  let bytes = 0
  function record(candidate, allowDependencyDirectory = false) {
    const cacheKey = (allowDependencyDirectory ? 'trace:' : 'file:') + candidate
    if (resolved.has(cacheKey)) return resolved.get(cacheKey)
    const path = realpathSync(candidate)
    const name = relative(root, path)
    if (!name || isAbsolute(name) || name === '..' || name.startsWith('..' + sep))
      throw new Error('Resolved runtime input is outside the installation')
    const category = traceCategory(root, name)
    if (category) fail('NEXT_TRACE_REFERENCES_UNREVIEWED_INPUTS', { [category]: 1 })
    const stat = lstatSync(path)
    const dependencyDirectory =
      stat.isDirectory() && allowDependencyDirectory && /^(?:\.next\/)?node_modules\//u.test(name)
    if (!stat.isFile() && !dependencyDirectory) throw new Error('Unqualified runtime input')
    if (!files.has(name)) {
      if (files.size >= maxFiles) throw new Error('Runtime input inventory exceeds bound')
      if (dependencyDirectory) {
        // The signed dependency-tree measurement separately covers the directory and all of its members.
        files.set(name, 'dependency-directory')
        dependencyDirectoryCount++
      } else {
        if (stat.size > 64 * 1024 * 1024 || (bytes += stat.size) > maxBytes)
          throw new Error('Runtime input byte inventory exceeds bound')
        files.set(name, sha(readFileSync(path)))
      }
    }
    resolved.set(cacheKey, name)
    return name
  }
  function tracedPath(base, value, allowDependencyDirectory = false) {
    if (typeof value !== 'string' || !value || isAbsolute(value)) throw new Error('Invalid traced runtime input')
    return record(resolve(base, value), allowDependencyDirectory)
  }
  function traceCategory(base, value) {
    if (typeof value !== 'string' || !value || isAbsolute(value)) return 'outside'
    const path = relative(root, resolve(base, value))
    const parts = path.split(sep)
    const top = parts[0]
    if (top === '..' || !top || isAbsolute(path)) return 'outside'
    if (parts.some(part => /^\.env(?:\.|$)/u.test(part))) return 'environment'
    if (parts.some(part => ['.git', '.codex', '.cursor', '.aws', '.ssh'].includes(part)))
      return 'developmentMetadata'
    if (['.appraise', '.appraisejs', '.tmp', 'review', 'tasks', 'e2e'].includes(top)) return 'fixtureOrLocalData'
    if (/(?:^|\/)(?:fixtures|__tests__)(?:\/|$)|\.(?:db|sqlite)(?:$|-)/u.test(path)) return 'fixtureOrLocalData'
    return null
  }
  function readManifest(path) {
    record(path)
    if (lstatSync(path).size > 4 * 1024 * 1024) throw new Error('Runtime manifest exceeds bound')
    return JSON.parse(readFileSync(path, 'utf8'))
  }
  const launcher = join(root, 'scripts/start-local.mjs')
  const readinessScripts = [
    'scripts/lib/local-startup.mjs',
    'scripts/lib/built-in-readiness.mjs',
    'scripts/lib/runtime-readiness.mjs',
    'scripts/lib/operation-handler-source-readiness.mjs',
    'scripts/lib/database-compatibility.mjs',
    'scripts/lib/migration-inventory.mjs',
    'scripts/generate-operation-handler-source-hash.mjs',
    'packages/cucumber-runtime/dist/index.js',
    'packages/cucumber-runtime/dist/hooks.js',
  ]
  record(launcher)
  readinessScripts.forEach(file => record(join(root, file)))
  const scripts = readManifest(join(root, 'package.json')).scripts
  if (scripts?.start !== 'node scripts/start-local.mjs start' || typeof scripts['sync-step-definitions'] !== 'string')
    throw new Error('Canonical installed start command unavailable')
  const fromLauncher = createRequire(launcher)
  const nextEntry = record(fromLauncher.resolve('next/dist/bin/next'))
  if (nextEntry !== 'node_modules/next/dist/bin/next') throw new Error('Resolved Next entry is not the launcher entry')
  const prismaEntry = record(fromLauncher.resolve('@prisma/client'))
  const generatedPrisma = record(createRequire(join(root, prismaEntry)).resolve('.prisma/client/default'))
  const engineDir = dirname(join(root, generatedPrisma))
  const engines = readdirSync(engineDir).filter(name => /^libquery_engine-.+\.so\.node$/u.test(name))
  if (engines.length !== 1) throw new Error('Prisma query engine resolution is ambiguous')
  const prismaEngine = record(join(engineDir, engines[0]))
  const required = readManifest(join(build, 'required-server-files.json'))
  if (!Array.isArray(required.files) || !required.files.length)
    throw new Error('Required Next server files unavailable')
  const serverTrace = join(build, 'next-server.js.nft.json')
  const traces = [serverTrace, join(build, 'next-minimal-server.js.nft.json')]
  function collect(directory, depth) {
    if (depth > 64) fail('INSTALLED_LAUNCHER_TRACE_BUDGET_EXCEEDED')
    for (const name of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, name.name)
      if (name.isDirectory()) collect(path, depth + 1)
      else if (name.name.endsWith('.nft.json')) {
        if (traces.length >= maxFiles) fail('INSTALLED_LAUNCHER_TRACE_BUDGET_EXCEEDED')
        traces.push(path)
      }
    }
  }
  collect(join(build, 'server'), 0)
  if (traces.length < 3) throw new Error('Next route traces unavailable')
  const listed = [[root, required.files]]
  let entriesExamined = required.files.length
  for (const path of traces.sort(byPath)) {
    const trace = readManifest(path)
    if (trace.version !== 1 || !Array.isArray(trace.files)) throw new Error('Unknown Next trace contract')
    entriesExamined += trace.files.length
    if (entriesExamined > 2_000_000) fail('INSTALLED_LAUNCHER_TRACE_BUDGET_EXCEEDED')
    listed.push([dirname(path), trace.files])
  }
  const counts = { outside: 0, environment: 0, developmentMetadata: 0, fixtureOrLocalData: 0 }
  for (const [base, entries] of listed) {
    for (const entry of entries) {
      const category = traceCategory(base, entry)
      if (category) counts[category]++
    }
  }
  if (Object.values(counts).some(Boolean)) fail('NEXT_TRACE_REFERENCES_UNREVIEWED_INPUTS', counts)
  for (const [base, entries] of listed) entries.forEach(file => tracedPath(base, file, true))
  const nextRoutes = readManifest(join(build, 'server/app-paths-manifest.json'))
  for (const route of Object.values(nextRoutes)) {
    const path = tracedPath(join(build, 'server'), route)
    if (!path.startsWith('.next/server/')) throw new Error('Next route escaped the server build')
    record(join(root, path + '.nft.json'))
  }
  const npm = executable('npm')
  if (executable('node') !== realpathSync(process.execPath)) fail('INSTALLED_LAUNCHER_NODE_RESOLUTION_MISMATCH')
  const npmStat = lstatSync(npm)
  if (!npmStat.isFile() || npmStat.size > 4 * 1024 * 1024) throw new Error('npm launcher unavailable')
  return {
    version: 1,
    nextEntry,
    prismaEntry,
    generatedPrisma,
    prismaEngine,
    npmEntrySha256: sha(readFileSync(npm)),
    packageScriptsSha256: sha(JSON.stringify([scripts.start, scripts['sync-step-definitions']])),
    traceCount: traces.length,
    dependencyDirectoryCount,
    fileCount: files.size,
    sha256: sha(JSON.stringify([...files].sort(([a], [b]) => byPath(a, b)))),
  }
}
