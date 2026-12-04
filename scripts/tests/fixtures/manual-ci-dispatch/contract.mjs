import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'

const provider = fileURLToPath(new URL('./provider.mjs', import.meta.url))
const providerDigest = '5cfd47309bc61a65dc497d3f49031429d67b74e1f357003f099c089711610324'
const projectIdSchema = z.enum(['fixture-north', 'fixture-south'])
const identity = z.number().int().positive().max(Number.MAX_SAFE_INTEGER)
const inputs = z.object({ environment: z.literal('disposable-loopback') }).strict()
const scopeSchema = inputs.extend({
  projectId: projectIdSchema,
  projectName: z.literal('Receipt'),
  repository: z.enum(['north/receipt', 'south/receipt']),
  repositoryId: identity,
  accountId: identity,
  login: z.literal('fixture-actor'),
  dispatchAllowed: z.boolean(),
  admission: z.enum(['atomic-fixture', 'mutable-ref-only']),
  workflow: z.literal('Appraise Playwright'),
  workflowPath: z.literal('.github/workflows/appraise-playwright.yml'),
  workflowId: identity,
  ref: z.literal('refs/heads/main'),
  revision: z.string().regex(/^[a-f0-9]{40}$/),
})
const confirmInput = z.object({ review: z.string().uuid(), confirmed: z.literal(true) }).strict()
const locator = z.object({ id: identity, attempt: identity })
const acknowledgement = z.discriminatedUnion('kind', [
  locator.extend({ kind: z.literal('accepted') }),
  z.object({ kind: z.literal('rejected') }),
])
const attemptReceipt = locator.extend({
  repositoryId: identity,
  headRepositoryId: identity,
  workflowId: identity,
  ref: z.string(),
  revision: z.string(),
  environment: z.string(),
  event: z.literal('workflow_dispatch'),
  status: z.enum(['queued', 'in_progress', 'completed']),
  conclusion: z.enum(['success', 'failure', 'cancelled']).nullable(),
})

function syntheticScope(projectId) {
  const north = projectId === 'fixture-north'
  return scopeSchema.parse({
    projectId,
    projectName: 'Receipt',
    repository: north ? 'north/receipt' : 'south/receipt',
    repositoryId: north ? 418 : 419,
    accountId: 42,
    login: 'fixture-actor',
    dispatchAllowed: true,
    admission: 'atomic-fixture',
    workflow: 'Appraise Playwright',
    workflowPath: '.github/workflows/appraise-playwright.yml',
    workflowId: north ? 471 : 472,
    ref: 'refs/heads/main',
    revision: (north ? 'a' : 'b').repeat(40),
    environment: 'disposable-loopback',
  })
}

function matchesConnection(scope, registered) {
  return (
    scope.projectId === registered.projectId &&
    scope.repository === registered.repository &&
    scope.repositoryId === registered.repositoryId &&
    scope.accountId === registered.accountId &&
    scope.login === registered.login &&
    scope.workflowId === registered.workflowId &&
    scope.ref === registered.ref
  )
}
const sameScope = (a, b) => JSON.stringify(a) === JSON.stringify(b)

/** Entirely outside the stock app. Only this fixed, digest-checked synthetic CLI can be called. */
export function openDispatchFixture(home) {
  mkdirSync(home, { recursive: true, mode: 0o700 })
  const journal = new DatabaseSync(join(home, 'journal.sqlite'))
  const simulation = new DatabaseSync(join(home, 'provider.sqlite'))
  journal.exec(`
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS reviews (
      id TEXT PRIMARY KEY, project TEXT NOT NULL, scope TEXT NOT NULL, expires INTEGER NOT NULL,
      claimed INTEGER NOT NULL DEFAULT 0, terminal TEXT, run INTEGER, attempt INTEGER
    ) STRICT;
  `)
  simulation.exec(`
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS targets (project TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS attempts (id INTEGER, attempt INTEGER, value TEXT NOT NULL, PRIMARY KEY (id, attempt)) STRICT;
    CREATE TABLE IF NOT EXISTS calls (project TEXT, operation TEXT) STRICT;
  `)
  const target = simulation.prepare('SELECT value FROM targets WHERE project = ?')
  for (const project of projectIdSchema.options) {
    simulation
      .prepare('INSERT OR IGNORE INTO targets VALUES (?, ?)')
      .run(project, JSON.stringify({ scope: syntheticScope(project), control: {} }))
  }

  async function call(operation, project, data = {}) {
    const script = await readFile(provider)
    if (createHash('sha256').update(script).digest('hex') !== providerDigest)
      throw new Error('Fixture CLI digest changed')
    // Execute the verified bytes, with no shell, PATH, inherited credentials or configurable executable.
    const result = await new Promise((resolve, reject) => {
      const child = execFile(
        process.execPath,
        ['--input-type=module', '-e', script.toString(), '--', 'fixture-ci', operation, project],
        { cwd: home, env: { APPRAISE_SYNTHETIC_CI: '1' }, timeout: 4000, maxBuffer: 8192 },
        (error, stdout) => (error ? reject(new Error('Synthetic provider response unavailable')) : resolve(stdout)),
      )
      child.stdin.on('error', () => {})
      child.stdin.end(JSON.stringify(data))
    })
    return JSON.parse(result)
  }

  const load = (project, review) =>
    journal.prepare('SELECT * FROM reviews WHERE project = ? AND id = ?').get(project, review)

  async function observe(project) {
    return scopeSchema.parse(await call('inspect', project))
  }

  async function review(project, input) {
    inputs.parse(input)
    projectIdSchema.parse(project)
    const scope = await observe(project)
    if (!matchesConnection(scope, syntheticScope(project)) || !scope.dispatchAllowed) return { state: 'scope-changed' }
    if (scope.admission !== 'atomic-fixture') return { state: 'ref-only-unavailable' }
    const id = randomUUID()
    journal
      .prepare('INSERT INTO reviews(id, project, scope, expires) VALUES (?, ?, ?, ?)')
      .run(id, project, JSON.stringify(scope), Date.now() + 10 * 60 * 1000)
    return { state: 'review', id, scope }
  }

  async function reconcile(project, id) {
    const row = load(project, id)
    if (!row) return { state: 'wrong-scope' }
    if (row.terminal) return { state: row.terminal }
    if (!row.claimed) return { state: row.expires <= Date.now() ? 'expired' : 'unconfirmed' }
    if (!row.run || !row.attempt) return { state: 'unknown' }
    const expected = scopeSchema.parse(JSON.parse(row.scope))
    try {
      if (!sameScope(await observe(project), expected)) return { state: 'unknown' }
      const parsed = attemptReceipt.safeParse(await call('attempt', project, { id: row.run, attempt: row.attempt }))
      if (!parsed.success) return { state: 'unknown' }
      const record = parsed.data
      if (
        record.id !== row.run ||
        record.attempt !== row.attempt ||
        record.repositoryId !== expected.repositoryId ||
        record.headRepositoryId !== expected.repositoryId ||
        record.workflowId !== expected.workflowId ||
        record.ref !== expected.ref ||
        record.revision !== expected.revision ||
        record.environment !== expected.environment ||
        (record.status === 'completed') !== (record.conclusion !== null) ||
        !sameScope(await observe(project), expected)
      )
        return { state: 'unknown' }
      return {
        state:
          record.conclusion === 'success'
            ? 'passed'
            : record.conclusion === 'failure'
              ? 'failed'
              : record.conclusion === 'cancelled'
                ? 'cancelled'
                : record.status,
        id: record.id,
        attempt: record.attempt,
      }
    } catch {
      return { state: 'unknown' }
    }
  }

  async function confirm(project, input) {
    const parsed = confirmInput.safeParse(input)
    if (!parsed.success) return { state: 'invalid-confirmation' }
    const id = parsed.data.review
    const row = load(project, id)
    if (!row || row.claimed || row.terminal) return reconcile(project, id)
    const expected = scopeSchema.parse(JSON.parse(row.scope))
    const current = await observe(project).catch(() => null)
    if (!sameScope(current, expected)) {
      journal.prepare("UPDATE reviews SET terminal = 'scope-changed' WHERE id = ? AND claimed = 0").run(id)
      return reconcile(project, id)
    }
    const claim = journal
      .prepare(
        'UPDATE reviews SET claimed = 1 WHERE project = ? AND id = ? AND claimed = 0 AND terminal IS NULL AND expires > ?',
      )
      .run(project, id, Date.now())
    if (claim.changes !== 1) return reconcile(project, id)
    // The durable claim precedes the one delivery. A crash or missing acknowledgement never releases it.
    try {
      const reply = acknowledgement.parse(await call('dispatch', project, { scope: expected }))
      if (reply.kind === 'rejected') {
        journal.prepare("UPDATE reviews SET terminal = 'scope-changed' WHERE id = ?").run(id)
      } else {
        journal.prepare('UPDATE reviews SET run = ?, attempt = ? WHERE id = ?').run(reply.id, reply.attempt, id)
      }
    } catch {
      return { state: 'unknown' }
    }
    return reconcile(project, id)
  }

  return {
    review,
    confirm,
    reconcile,
    // Test-driver controls. The rehearsal page never accepts these from HTTP.
    simulate(project, { scope = {}, control = {} }) {
      const original = JSON.parse(target.get(project).value)
      simulation
        .prepare('UPDATE targets SET value = ? WHERE project = ?')
        .run(JSON.stringify({ scope: { ...original.scope, ...scope }, control }), project)
    },
    async refOnlyControl(project) {
      return call('ref-only-control', project, { scope: await observe(project) })
    },
    calls() {
      return simulation.prepare('SELECT project, operation FROM calls ORDER BY rowid').all()
    },
    storedAttempts() {
      return simulation
        .prepare('SELECT value FROM attempts ORDER BY id')
        .all()
        .map(row => JSON.parse(row.value))
    },
    close() {
      journal.close()
      simulation.close()
    },
  }
}
