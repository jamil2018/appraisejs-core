import { DatabaseSync } from 'node:sqlite'

const [operation, projectId] = process.argv.slice(2)
if (
  process.argv.length !== 4 ||
  !['inspect', 'dispatch', 'attempt', 'ref-only-control'].includes(operation) ||
  !['fixture-north', 'fixture-south'].includes(projectId) ||
  process.env.APPRAISE_SYNTHETIC_CI !== '1'
)
  process.exit(90)
const raw = []
let size = 0
for await (const chunk of process.stdin) {
  size += chunk.length
  if (size > 8192) process.exit(91)
  raw.push(chunk)
}
const request = JSON.parse(Buffer.concat(raw).toString())
const db = new DatabaseSync('provider.sqlite')
db.exec('PRAGMA busy_timeout = 5000')
const read = () => JSON.parse(db.prepare('SELECT value FROM targets WHERE project = ?').get(projectId).value)
const selectAttempt = () =>
  db.prepare('SELECT value FROM attempts WHERE id = ? AND attempt = ?').get(request.id, request.attempt)

function dispatch() {
  db.exec('BEGIN IMMEDIATE')
  try {
    let { scope, control } = read()
    db.prepare('INSERT INTO calls(project, operation) VALUES (?, ?)').run(projectId, operation)
    // Simulate ref movement at admission, after the caller's latest preflight.
    if (control.moveOnDispatch) {
      scope = { ...scope, revision: 'f'.repeat(40) }
      db.prepare('UPDATE targets SET value = ? WHERE project = ?').run(JSON.stringify({ scope, control }), projectId)
    }
    if (
      operation !== 'ref-only-control' &&
      (!scope.dispatchAllowed ||
        scope.admission !== 'atomic-fixture' ||
        JSON.stringify(scope) !== JSON.stringify(request.scope))
    ) {
      db.exec('COMMIT')
      return { kind: 'rejected' }
    }
    const id = db.prepare('SELECT COALESCE(MAX(id), 7300) + 1 AS next FROM attempts').get().next
    const attempt = 1
    const receipt = {
      id,
      attempt,
      repositoryId: scope.repositoryId,
      headRepositoryId: scope.repositoryId,
      workflowId: scope.workflowId,
      ref: scope.ref,
      revision: scope.revision,
      environment: request.scope.environment,
      event: 'workflow_dispatch',
      status: 'completed',
      conclusion: control.conclusion ?? 'success',
    }
    db.prepare('INSERT INTO attempts VALUES (?, ?, ?)').run(id, attempt, JSON.stringify(receipt))
    db.exec('COMMIT')
    if (control.loseAcknowledgement) process.exit(92)
    return { kind: 'accepted', id, attempt }
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw error
  }
}

let output
if (operation === 'inspect') output = read().scope
else if (operation === 'attempt') {
  db.prepare('INSERT INTO calls(project, operation) VALUES (?, ?)').run(projectId, operation)
  const { control } = read()
  if (control.failReadback) process.exit(93)
  const row = selectAttempt()
  output = row ? { ...JSON.parse(row.value), ...control.mismatch } : null
} else output = dispatch()

process.stdout.write(JSON.stringify(output))
db.close()
