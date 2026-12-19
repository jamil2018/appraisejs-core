import assert from 'node:assert/strict'
import { spawnSync, execFileSync } from 'node:child_process'
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, test } from 'node:test'
import { verifiedDatabaseMigrations } from '../lib/migration-inventory.mjs'
import { inspect, sha256, sourceTree } from '../first-scenario-review/inspect.mjs'
import { canonicalOperationJson } from '../../packages/cucumber-runtime/dist/canonical-json.js'
import { builtInStepDefinitions } from '../../packages/cucumber-runtime/dist/step-definitions/builtins.js'
import {
  computeStepDefinitionHashes,
  computeStepExecutableReadiness,
  computeStepReferenceHash,
  stepDefinitionContentHash,
} from '../../packages/cucumber-runtime/dist/step-definitions/contracts.js'

const checkout = process.cwd()
const reviewed = JSON.parse(readFileSync('scripts/first-scenario-review/reviewed-inventory.json', 'utf8'))
const storageV2 = JSON.parse(readFileSync('scripts/first-scenario-review/storage-v2-pins.json', 'utf8'))
const scratch = mkdtempSync(join(realpathSync(tmpdir()), 'first-scenario-review-'))
after(() => rmSync(scratch, { force: true, recursive: true }))
const build = join(scratch, '.next')
mkdirSync(join(build, 'server'), { recursive: true })
mkdirSync(join(build, 'static'))
for (const file of ['required-server-files.json', 'routes-manifest.json']) writeFileSync(join(build, file), '{}')
writeFileSync(join(build, 'BUILD_ID'), 'synthetic-build-fixture')
writeFileSync(
  join(build, 'server/app-paths-manifest.json'),
  JSON.stringify({
    '/(base)/authoring/page': 'app/authoring/page.js',
    '/(base)/authoring/drafts/[draftId]/page': 'app/authoring/drafts/page.js',
  }),
)
for (const path of ['app/authoring/page.js', 'app/authoring/drafts/page.js']) {
  mkdirSync(join(build, 'server', path, '..'), { recursive: true })
  writeFileSync(join(build, 'server', path), '/* synthetic build bytes */')
}

function createInstallation(installation) {
  for (const dir of [
    'src',
    'scripts',
    'config',
    'public',
    'packages/cucumber-runtime/dist',
    'packages/appraisejs/dist',
    'packages/locator-picker-companion/dist',
    'packages/cucumber-runtime/src',
    'packages/appraisejs/src',
    'packages/locator-picker-companion/src',
  ]) {
    mkdirSync(join(installation, dir), { recursive: true })
  }
  for (const path of [
    'package.json',
    'package-lock.json',
    'next.config.ts',
    'tsconfig.json',
    'tsconfig.build.json',
    'cucumber.mjs',
    'packages/cucumber-runtime/package.json',
    'packages/appraisejs/package.json',
    'packages/locator-picker-companion/package.json',
  ]) {
    copyFileSync(path, join(installation, path))
  }
  mkdirSync(join(installation, 'prisma'))
}

// The forensic reader requires the exact V2 ledger. Stage the CLI beside that
// inventory so both the database and the reader see the same verified migration set.
const root = join(scratch, 'review-v2')
createInstallation(root)
const migrations = verifiedDatabaseMigrations(checkout)
const cutoff = migrations.findIndex(row => row.name === storageV2.migrationName)
assert.ok(cutoff >= 0, 'Missing first-publication V2 migration')
const v2 = migrations.slice(0, cutoff + 1)
assert.equal(sha256(JSON.stringify(v2)), storageV2.migrationsSha256)
writeFileSync(join(root, 'prisma/migration-inventory.json'), JSON.stringify({ schemaVersion: 1, migrations: v2 }))
for (const { name } of v2) {
  const dir = join('prisma/migrations', name)
  cpSync(dir, join(root, dir), { recursive: true })
}
for (const path of [
  'prisma/schema.prisma',
  'scripts/lib/migration-inventory.mjs',
  ...Object.values(reviewed.entries).flatMap(Object.keys),
]) {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  copyFileSync(path, join(root, path))
}
for (const dir of ['scripts/first-scenario-review', 'packages/cucumber-runtime/dist']) {
  cpSync(dir, join(root, dir), { recursive: true })
}
symlinkSync(join(checkout, 'node_modules'), join(root, 'node_modules'), 'junction')

function migrate(cwd, database) {
  execFileSync(process.execPath, [join(checkout, 'e2e/apply-migrations.mjs')], {
    cwd,
    env: { ...process.env, DATABASE_URL: 'file:' + database },
  })
}

const fresh = join(scratch, 'fresh.db')
migrate(root, fresh)
const db = new DatabaseSync(fresh)
db.exec(`
  INSERT INTO TargetProject (id, kind, canonicalIdentity, displayName, fingerprint, updatedAt)
    VALUES ('first','LOCAL_WORKSPACE','fixture:first','Fresh fixture','fixture-first',CURRENT_TIMESTAMP),
      ('second','LOCAL_WORKSPACE','fixture:second','Second fixture','fixture-second',CURRENT_TIMESTAMP);
  INSERT INTO QualityJourneySharedResourceCoverage (targetProjectId, kind)
    SELECT 'first',column1 FROM (VALUES ('LOCATOR'),('LOCATOR_GROUP'),('MODULE'),('TEST_CASE'),('TEST_SUITE'));
  INSERT INTO Module (id, name, targetProjectId, updatedAt)
    VALUES ('module','Catalog','first',CURRENT_TIMESTAMP), ('other-module','Warehouse','second',CURRENT_TIMESTAMP);
  INSERT INTO TestSuite (id,name,moduleId,targetProjectId,updatedAt)
    VALUES ('suite','Smoke','module','first',CURRENT_TIMESTAMP), ('other-suite','Smoke','other-module','second',CURRENT_TIMESTAMP);
  INSERT INTO QualityJourneySharedResourceGuard (targetProjectId,kind,resourceId,coverageState,coverageDigest)
    VALUES ('first','MODULE','module','COMPLETE_V1','${'a'.repeat(64)}'),
      ('first','TEST_SUITE','suite','COMPLETE_V1','${'b'.repeat(64)}');
  INSERT INTO AuthoringScenarioDraft (id,targetProjectId,suiteId,requestId,createHash,contentJson,updatedAt)
    VALUES ('draft','first','suite','request','digest','{}',CURRENT_TIMESTAMP);
`)
db.close()

function run(database, project = 'first', ...args) {
  return runCli(root, database, project, ...args)
}

function runCli(cliRoot, database, project, ...args) {
  const before = sha256(readFileSync(database))
  const run = spawnSync(
    process.execPath,
    [
      join(cliRoot, 'scripts/first-scenario-review/check.mjs'),
      '--db',
      database,
      '--build',
      build,
      '--project',
      project,
      ...args,
    ],
    { encoding: 'utf8' },
  )
  assert.equal(run.status, 2, run.stderr)
  assert.equal(sha256(readFileSync(database)), before, 'CLI must preserve the complete SQLite bytes')
  const result = JSON.parse(run.stdout)
  assert.equal(result.outcome, 'BLOCKED')
  return result
}

function finding(result, code, status) {
  const row = result.checks.find(item => item.code === code)
  assert.equal(row?.status, status, code)
  return row
}

function variant(name, change) {
  const path = join(scratch, name + '.db')
  copyFileSync(fresh, path)
  const fixture = new DatabaseSync(path)
  try {
    change(fixture)
  } finally {
    fixture.close()
  }
  return path
}

test('CLI reads the fresh migrated project and reports independently verified facts and open closure', () => {
  const result = run(fresh)
  const currentSource = sourceTree(root)
  assert.deepEqual(result.artifacts.source, currentSource)
  if (currentSource.sha256 === reviewed.source.sha256) finding(result, 'REVIEWED_SOURCE_SNAPSHOT_MATCH', 'verified')
  else finding(result, 'REVIEWED_SOURCE_SNAPSHOT_STALE', 'unsupported')
  const currentReviewFixture = inspect({
    root,
    build,
    database: fresh,
    projectId: 'first',
    reviewed: { ...reviewed, source: currentSource },
  })
  finding(currentReviewFixture, 'REVIEWED_SOURCE_SNAPSHOT_MATCH', 'verified')
  assert.equal(currentReviewFixture.outcome, 'BLOCKED')
  finding(result, 'SQLITE_SCHEMA_MATCH', 'verified')
  finding(result, 'MIGRATION_LEDGER_MATCH', 'verified')
  assert.deepEqual(finding(result, 'CLEAN_PROFILE_V2_SCHEMA_CENSUS', 'verified').profile.counts, {
    tables: 148,
    journeyId: 50,
    targetProjectId: 63,
    referenceFields: 63,
  })
  finding(result, 'NEXT_SERVER_ARTIFACTS_FINGERPRINTED', 'verified')
  finding(result, 'LIVE_GUARD_IDENTITY_CHECK', 'verified')
  finding(result, 'KNOWN_JOURNEY_LINEAGE', 'verified')
  assert.ok(finding(result, 'WORKER_SLOT_AND_WAIT_LINEAGE', 'verified').counts.idle > 0)
  assert.equal(finding(result, 'ROOT_FOREIGN_KEY_INVENTORY_MATCH', 'verified').edges, 19)
  finding(result, 'ROOT_FOREIGN_KEY_REFERENCE_CENSUS', 'verified')
  assert.equal(finding(result, 'DRAFT_SUITE_IDENTITY_CHECK', 'verified').activeSameProjectSuites, 1)
  finding(result, 'DOMAIN_COVERAGE_INCOMPLETE', 'unsupported')
  finding(result, 'BUILD_TO_REVIEWED_SOURCE_PROVENANCE_UNAVAILABLE', 'unsupported')
  assert.ok(finding(result, 'SCHEMA_CLASSIFICATION_REMAINS_OPEN', 'not_yet_inventoried').models.JourneyStagePin)
  finding(run(fresh, 'unknown'), 'PROJECT_ID_NOT_FOUND', 'unsupported')
})

test('the checkout CLI refuses project inspection for a newer unreviewed migration set', () => {
  const latest = join(scratch, 'latest.db')
  migrate(checkout, latest)
  const result = runCli(checkout, latest, 'first')
  assert.deepEqual(result.artifacts.source, sourceTree(checkout))
  finding(result, 'SQLITE_SCHEMA_DRIFT', 'unsupported')
  finding(result, 'MIGRATION_LEDGER_INCOMPLETE_OR_DRIFTED', 'unsupported')
  assert.ok(!result.checks.some(row => ['PROJECT_ID_NOT_FOUND', 'EXACT_PROJECT_ID_FOUND'].includes(row.code)))
})

test('different build bytes, SQLite schema and applied migration drift are distinguished', () => {
  const original = run(fresh)
  writeFileSync(join(build, 'server/app/authoring/page.js'), '/* different synthetic build bytes */')
  assert.notEqual(run(fresh).artifacts.build.sha256, original.artifacts.build.sha256)
  const changed = variant('schema-drift', db => db.exec('CREATE TABLE UnreviewedOmission (id INTEGER PRIMARY KEY)'))
  const drift = run(changed)
  finding(drift, 'SQLITE_SCHEMA_DRIFT', 'unsupported')
  assert.ok(!drift.checks.some(row => row.code === 'EXACT_PROJECT_ID_FOUND'))

  const incomplete = variant('missing-migration', db =>
    db.exec(
      'DELETE FROM _prisma_migrations WHERE migration_name = (SELECT max(migration_name) FROM _prisma_migrations)',
    ),
  )
  finding(run(incomplete), 'MIGRATION_LEDGER_INCOMPLETE_OR_DRIFTED', 'unsupported')
})

test('a separate pin binds verified source, inventory, installed files and the SQLite schema without granting authority', () => {
  const installation = join(scratch, 'binding-install')
  const installedBuild = join(installation, '.next')
  cpSync(build, installedBuild, { recursive: true })
  createInstallation(installation)
  cpSync(join(root, 'prisma'), join(installation, 'prisma'), { recursive: true })
  // Bind the synthetic installation's actual source and Prisma file. The SQLite
  // schema and ledger still have to match the independent V2 pins.
  const entries = Object.fromEntries(
    Object.entries(reviewed.entries).map(([area, files]) => [
      area,
      Object.fromEntries(Object.keys(files).map(path => [path, sha256(readFileSync(path))])),
    ]),
  )
  const current = {
    ...reviewed,
    prismaSchemaSha256: sha256(readFileSync(join(root, 'prisma/schema.prisma'))),
    sqliteSchemaSha256: storageV2.sqliteSchemaSha256,
    migrationsSha256: storageV2.migrationsSha256,
    source: sourceTree(root),
    entries,
  }
  const inventory = Buffer.from(JSON.stringify(current))
  const input = { root, build: installedBuild, database: fresh, projectId: 'first', reviewed: current, inventory }
  const original = inspect(input)
  const bytes = Buffer.from(JSON.stringify(original.artifacts.bindingInputs))
  const manifest = { bytes, pin: sha256(bytes) }
  const bound = inspect({ ...input, manifest })
  finding(bound, 'PINNED_ARTIFACT_INPUTS_MATCH', 'verified')
  finding(bound, 'INSTALLED_SOURCE_MATCHES_REVIEWED_SOURCE', 'unsupported')
  finding(bound, 'BUILD_TO_REVIEWED_SOURCE_PROVENANCE_UNAVAILABLE', 'unsupported')
  finding(bound, 'DOMAIN_COVERAGE_INCOMPLETE', 'unsupported')
  assert.equal(bound.outcome, 'BLOCKED')
  finding(
    inspect({ ...input, manifest: { ...manifest, bytes: Buffer.concat([bytes, Buffer.from('\n')]) } }),
    'MANIFEST_PIN_MISMATCH',
    'unsupported',
  )
  const staleBytes = Buffer.from(JSON.stringify({ ...original.artifacts.bindingInputs, inventoryVersion: 0 }))
  finding(
    inspect({ ...input, manifest: { bytes: staleBytes, pin: sha256(staleBytes) } }),
    'PINNED_ARTIFACT_INPUTS_DRIFT',
    'unsupported',
  )
  const schemaDrift = variant('binding-schema-drift', db => db.exec('CREATE TABLE unexpected (value TEXT)'))
  finding(inspect({ ...input, manifest, database: schemaDrift }), 'PINNED_ARTIFACT_INPUTS_DRIFT', 'unsupported')
  finding(
    inspect({ ...input, manifest, inventory: Buffer.concat([inventory, Buffer.from('\n')]) }),
    'PINNED_ARTIFACT_INPUTS_DRIFT',
    'unsupported',
  )
  const buildConfig = join(installation, 'tsconfig.build.json')
  const configBytes = readFileSync(buildConfig)
  writeFileSync(buildConfig, '{}')
  finding(inspect({ ...input, manifest }), 'PINNED_ARTIFACT_INPUTS_DRIFT', 'unsupported')
  writeFileSync(buildConfig, configBytes)
  const installedSchema = join(installation, 'prisma/schema.prisma')
  const schemaBytes = readFileSync(installedSchema)
  writeFileSync(installedSchema, Buffer.concat([schemaBytes, Buffer.from('\n// drift')]))
  finding(inspect({ ...input, manifest }), 'PINNED_ARTIFACT_INPUTS_DRIFT', 'unsupported')
  writeFileSync(installedSchema, schemaBytes)
  const asset = join(installedBuild, 'static', 'app.js')
  writeFileSync(asset, 'changed installed asset')
  finding(inspect({ ...input, manifest }), 'PINNED_ARTIFACT_INPUTS_DRIFT', 'unsupported')
  rmSync(asset)
  writeFileSync(join(installation, 'src/install-change.ts'), 'changed installed source')
  finding(inspect({ ...input, manifest }), 'PINNED_ARTIFACT_INPUTS_DRIFT', 'unsupported')
})

test('authored invocation census distinguishes a stored identity from definition and binding qualification', () => {
  const definition = builtInStepDefinitions.find(
    candidate => candidate.inputs.length === 1 && candidate.inputs[0].type === 'locator',
  )
  const hashes = computeStepDefinitionHashes(definition)
  const invocation = {
    step: {
      id: definition.identity.id,
      version: definition.identity.version,
      definitionHash: computeStepReferenceHash(definition),
    },
    inputs: { [definition.inputs[0].name]: 'receipt' },
  }
  const source = variant('authored-step-identity', db => {
    db.exec(`INSERT INTO TestCase (id,title,description,targetProjectId,updatedAt)
      VALUES ('case','Review receipt','','first',CURRENT_TIMESTAMP);
      INSERT INTO LocatorGroup (id,name,moduleId,targetProjectId,updatedAt)
      VALUES ('catalog','Catalog','module','first',CURRENT_TIMESTAMP);
      INSERT INTO Locator (id,name,value,locatorGroupId,targetProjectId,updatedAt)
      VALUES ('receipt','Receipt','#receipt','catalog','first',CURRENT_TIMESTAMP);`)
    db.prepare(
      `INSERT INTO StepDefinition (id,version,status,title,description,definitionJson,definitionHash,executionHash,provenanceJson)
      VALUES (?,?,'ready','Receipt','',?,?,?,'{}')`,
    ).run(
      definition.identity.id,
      definition.identity.version,
      JSON.stringify(definition),
      hashes.definitionHash,
      hashes.executionHash,
    )
    db.prepare(
      `INSERT INTO StepExecutionBinding (stepId,stepVersion,kind,bindingJson,bindingHash)
                VALUES (?,?,?,?,?)`,
    ).run(
      definition.identity.id,
      definition.identity.version,
      definition.execution.kind,
      JSON.stringify(definition.execution),
      hashes.executionHash,
    )
    const registryManifestHash = 'sha256:' + 'c'.repeat(64)
    const conformanceRunId = 'local-fixture'
    const receipt = {
      step: { id: definition.identity.id, version: definition.identity.version },
      ...hashes,
      registryManifestHash,
      conformanceRunId,
      reviewAuthority: 'Fixture only',
      executableReadiness: computeStepExecutableReadiness(definition, registryManifestHash, conformanceRunId),
      publishedAt: '2026-01-01T00:00:00.000Z',
    }
    db.prepare(
      `INSERT INTO StepPublicationReceipt (stepId,stepVersion,receiptJson,receiptHash,
                registryManifestHash,conformanceRunId,reviewAuthority) VALUES (?,?,?,?,?,?,?)`,
    ).run(
      definition.identity.id,
      definition.identity.version,
      JSON.stringify(receipt),
      stepDefinitionContentHash(receipt),
      registryManifestHash,
      conformanceRunId,
      receipt.reviewAuthority,
    )
    db.prepare(
      `INSERT INTO TestCaseStep (id,testCaseId,"order",gherkinStep,icon,label,invocationJson)
      VALUES ('step','case',0,'Then receipt appears','VALIDATION','Receipt',?)`,
    ).run(JSON.stringify(invocation))
  })
  const known = run(source)
  assert.equal(
    finding(known, 'AUTHORED_STEP_REFERENCE_IDENTITIES', 'not_yet_inventoried').invocations.bindingMetadataMatched,
    1,
  )
  assert.equal(finding(known, 'AUTHORED_STEP_REFERENCE_IDENTITIES', 'not_yet_inventoried').counts.matchedIdentities, 1)
  assert.equal(
    finding(known, 'AUTHORED_STEP_REFERENCE_IDENTITIES', 'not_yet_inventoried').invocations.scopedLocators,
    1,
  )
  const db = new DatabaseSync(source)
  const write = db.prepare('UPDATE TestCaseStep SET invocationJson=?')
  write.run(JSON.stringify({ ...invocation, inputs: { [definition.inputs[0].name]: { id: 'receipt' } } }))
  assert.equal(
    finding(run(source), 'AUTHORED_STEP_REFERENCE_IDENTITIES', 'not_yet_inventoried').invocations.scopedLocators,
    1,
  )
  db.exec("UPDATE Locator SET archivedAt=CURRENT_TIMESTAMP WHERE id='receipt'")
  assert.equal(
    finding(run(source), 'AUTHORED_STEP_REFERENCE_IDENTITIES', 'unsupported').invocations.unresolvedLocators,
    1,
  )
  write.run(JSON.stringify({ ...invocation, inputs: { unexpected: 'receipt' } }))
  assert.equal(finding(run(source), 'AUTHORED_STEP_REFERENCE_IDENTITIES', 'unsupported').invocations.invalid, 1)
  write.run(JSON.stringify({ ...invocation, step: { ...invocation.step, definitionHash: 'sha256:' + 'a'.repeat(64) } }))
  assert.equal(finding(run(source), 'AUTHORED_STEP_REFERENCE_IDENTITIES', 'unsupported').invocations.invalid, 1)
  write.run(JSON.stringify({ ...invocation, step: { ...invocation.step, id: 'missing-step' } }))
  db.close()
  assert.equal(finding(run(source), 'AUTHORED_STEP_REFERENCE_IDENTITIES', 'unsupported').counts.unresolved, 1)
})

test('reconciliation observation detects stale guards and changed draft references on a disposable snapshot', () => {
  const local = { title: 'Draft', steps: [], tagIds: [] }
  const project = variant('reconciliation-observation', db =>
    db.prepare('UPDATE AuthoringScenarioDraft SET contentJson=?').run(JSON.stringify(local)),
  )
  const initial = run(project)
  finding(initial, 'DRAFT_DECLARED_REFERENCE_IDENTITIES', 'verified')
  const db = new DatabaseSync(project)
  const before = sha256(readFileSync(project))
  db.exec(
    "BEGIN IMMEDIATE; UPDATE QualityJourneySharedResourceGuard SET epoch=epoch+1 WHERE resourceId='suite'; ROLLBACK",
  )
  assert.equal(sha256(readFileSync(project)), before)
  assert.equal(run(project).artifacts.reconciliationObservation, initial.artifacts.reconciliationObservation)
  db.exec("UPDATE QualityJourneySharedResourceGuard SET epoch=epoch+1 WHERE resourceId='suite'")
  const updated = run(project)
  assert.notEqual(updated.artifacts.reconciliationObservation, initial.artifacts.reconciliationObservation)
  db.prepare('UPDATE AuthoringScenarioDraft SET contentJson=?').run(
    JSON.stringify({ ...local, tagIds: ['missing-tag'] }),
  )
  db.close()
  const changed = run(project)
  assert.notEqual(changed.artifacts.reconciliationObservation, updated.artifacts.reconciliationObservation)
  finding(changed, 'DRAFT_DECLARED_REFERENCE_IDENTITIES', 'unsupported')
})

test('a database with a journal sidecar is refused before inspection', () => {
  const path = variant('sidecar', () => {})
  const wal = path + '-wal'
  writeFileSync(wal, 'disposable test sidecar')
  const before = sha256(readFileSync(wal))
  finding(run(path), 'OFFLINE_SNAPSHOT_REQUIRED_SQLITE_SIDECAR_PRESENT', 'unsupported')
  assert.equal(sha256(readFileSync(wal)), before)
})

test('the CLI refuses multiple project selectors instead of choosing one', () => {
  const before = sha256(readFileSync(fresh))
  const result = spawnSync(
    process.execPath,
    [
      'scripts/first-scenario-review/check.mjs',
      '--db',
      fresh,
      '--build',
      build,
      '--project',
      'first',
      '--project',
      'second',
    ],
    { encoding: 'utf8' },
  )
  assert.equal(result.status, 1)
  assert.match(result.stderr, /Usage:/)
  assert.equal(sha256(readFileSync(fresh)), before)
})

test('omitted reviewed source and changed Prisma schema cannot inherit the canonical snapshot', () => {
  const reviewedSource = 'src/actions/test-case/test-case-actions.ts'
  const altered = join(scratch, 'altered-source')
  for (const dir of [
    'src/actions/test-case',
    'scripts',
    'config',
    'prisma',
    'packages/cucumber-runtime/src',
    'packages/appraisejs/src',
    'packages/locator-picker-companion/src',
  ])
    mkdirSync(join(altered, dir), { recursive: true })
  for (const file of [
    'package.json',
    'package-lock.json',
    'next.config.ts',
    'tsconfig.json',
    'tsconfig.build.json',
    'cucumber.mjs',
    'packages/cucumber-runtime/package.json',
    'packages/appraisejs/package.json',
    'packages/locator-picker-companion/package.json',
  ])
    copyFileSync(file, join(altered, file))
  copyFileSync('prisma/migration-inventory.json', join(altered, 'prisma/migration-inventory.json'))
  mkdirSync(join(altered, 'prisma/migrations'), { recursive: true })
  for (const { name } of JSON.parse(readFileSync('prisma/migration-inventory.json', 'utf8')).migrations) {
    mkdirSync(join(altered, 'prisma/migrations', name))
    copyFileSync(
      join(checkout, 'prisma/migrations', name, 'migration.sql'),
      join(altered, 'prisma/migrations', name, 'migration.sql'),
    )
  }
  writeFileSync(join(altered, 'prisma/schema.prisma'), readFileSync('prisma/schema.prisma', 'utf8') + '\n// Drift\n')
  const result = inspect({ root: altered, database: fresh, projectId: 'first', build, reviewed })
  finding(result, 'REVIEWED_SOURCE_SNAPSHOT_STALE', 'unsupported')
  finding(result, 'REVIEWED_SCHEMA_AND_MIGRATIONS_MATCH_CHECK', 'unsupported')
  assert.ok(result.checks.some(row => row.code === 'REVIEWED_FILE_CHANGED_OR_MISSING' && row.path === reviewedSource))
})

test('an unreviewed physical reference and a removed constraint refuse the schema census', () => {
  const extra = variant('unreviewed-root-fk', db => {
    db.exec('CREATE TABLE UnreviewedSuiteReference (suiteId TEXT REFERENCES TestSuite(id) ON DELETE RESTRICT)')
  })
  const newEdge = finding(run(extra), 'ROOT_FOREIGN_KEY_INVENTORY_DRIFT', 'unsupported')
  assert.deepEqual(
    newEdge.unreviewed.map(row => [row.source, row.column, row.target]),
    [['UnreviewedSuiteReference', 'suiteId', 'TestSuite']],
  )
  const missing = variant('removed-root-fk', db => db.exec('DROP TABLE TestSuiteMetrics'))
  assert.deepEqual(finding(run(missing), 'ROOT_FOREIGN_KEY_INVENTORY_DRIFT', 'unsupported').missing, [
    ['TestSuiteMetrics', 'testSuiteId', 'TestSuite', 'CASCADE'],
  ])
})

test('root census distinguishes valid local references, cross-project peers and orphan roots', () => {
  const tag = `INSERT INTO Tag (id, name, tagExpression, targetProjectId, updatedAt)
                VALUES ('local-tag','Local','@local','first',CURRENT_TIMESTAMP),
                       ('foreign-tag','Foreign','@foreign','second',CURRENT_TIMESTAMP)`
  const insert = (db, tagId, suiteId) => {
    db.exec(tag)
    db.prepare('INSERT INTO _TagToTestSuite (A,B) VALUES (?,?)').run(tagId, suiteId)
  }
  const edge = (database, status) =>
    finding(run(database), 'ROOT_FOREIGN_KEY_REFERENCE_CENSUS', status).counts.find(row =>
      row.edge.startsWith('_TagToTestSuite.B'),
    )
  const local = variant('same-project-root-fk', db => {
    insert(db, 'local-tag', 'suite')
    db.exec("INSERT INTO _TagToTestSuite (A,B) VALUES ('foreign-tag','other-suite')")
  })
  assert.equal(edge(local, 'verified').related, 1)
  const crossProject = variant('foreign-project-root-fk', db => insert(db, 'foreign-tag', 'suite'))
  assert.equal(edge(crossProject, 'unsupported').crossProject, 1)
  const orphan = variant('orphan-root-fk', db => {
    db.exec('PRAGMA foreign_keys = OFF')
    insert(db, 'local-tag', 'absent-suite')
  })
  assert.equal(edge(orphan, 'unsupported').unresolvedRoot, 1)
  const ownerless = variant('orphan-owner-fk', db => {
    db.exec('PRAGMA foreign_keys = OFF')
    insert(db, 'absent-tag', 'suite')
  })
  assert.equal(edge(ownerless, 'unsupported').unresolvedOwner, 1)
})

test('cross-project or unresolved suite references fail closed even with identical display names', () => {
  const cross = variant('cross-project', db => db.exec("UPDATE AuthoringScenarioDraft SET suiteId='other-suite'"))
  assert.equal(finding(run(cross), 'KNOWN_CROSS_PROJECT_EDGES', 'unsupported').counts.draftSuite, 1)
  const missing = variant('unresolved-suite', db => db.exec("UPDATE AuthoringScenarioDraft SET suiteId='absent-suite'"))
  assert.equal(finding(run(missing), 'DRAFT_SUITE_IDENTITY_CHECK', 'unsupported').unavailableDrafts, 1)
})

test('unattributable PREPARING Use and incomplete run history block the review', () => {
  const conflicting = variant('incomplete-history', db => {
    // Deliberately simulate an incomplete historical import in a disposable copy.
    db.exec('PRAGMA foreign_keys = OFF')
    const useId = '1'.repeat(64)
    db.prepare(
      `INSERT INTO QualityJourneySharedResourceUse
      (id, journeyId, targetProjectId, sourceKind, sourceOwnerId, sourceDigest, dependencyDigest, claimSetDigest, claimSetCount)
      VALUES (?,'missing-journey','first','ENSURE','missing-owner',?,?,?,1)`,
    ).run(useId, ...Array(3).fill('a'.repeat(64)))
    db.prepare(
      `INSERT INTO QualityJourneySharedResourceClaim
      (id,useId,journeyId,targetProjectId,kind,resourceId,dependencyDigest,claimEpoch)
      VALUES (?,?,'missing-journey','first','TEST_SUITE','suite',?,0)`,
    ).run('2'.repeat(64), useId, 'a'.repeat(64))
    db.exec(`INSERT INTO TestRun (id, name, runId, updatedAt, completedAt, environmentId, targetProjectId)
      VALUES ('run', 'Incomplete fixture run', 'run-display', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 'missing-environment', 'first')`)
  })
  const result = run(conflicting)
  const conflicts = finding(result, 'USE_AND_CLAIM_CENSUS', 'unsupported').counts
  assert.equal(conflicts.preparingUses, 1)
  assert.equal(conflicts.protectedClaims, 1)
  assert.equal(finding(result, 'KNOWN_RETAINED_HISTORY', 'unsupported').counts.completedRunsWithoutReport, 1)
})

test('read-attempt, stage pin and worker wait identity checks distinguish incomplete imports', () => {
  const addConversations = db =>
    db.exec(`
    INSERT INTO ProjectConversation (id,targetProjectId,title,updatedAt)
      VALUES ('local-chat','first','Local chat',CURRENT_TIMESTAMP), ('foreign-chat','second','Foreign chat',CURRENT_TIMESTAMP);
    INSERT INTO ProjectConversationMessage (id,conversationId,ordinal,role,content,turnId)
      VALUES ('own-message','local-chat',1,'USER','Synthetic request','own-turn'),
        ('other-message','foreign-chat',1,'USER','Synthetic request','foreign-turn');
  `)
  const valid = variant('valid-read', db => {
    addConversations(db)
    db.exec(`INSERT INTO ProjectConversationRead (id,conversationId,messageId,provider,engine,state,blockedConversationId,expiresAt)
      VALUES ('read','local-chat','own-message','CHATGPT','RESPONSES','RUNNING','local-chat',CURRENT_TIMESTAMP)`)
  })
  assert.deepEqual(finding(run(valid), 'KNOWN_REFERENCE_SCOPE_CHECK', 'verified').counts, {
    conversationReads: 0,
    stagePins: 0,
    workerWaits: 0,
  })
  const broken = variant('incomplete-references', db => {
    // Deliberate inconsistency models an offline import with incomplete references.
    db.exec('PRAGMA foreign_keys = OFF')
    addConversations(db)
    db.exec(`
      INSERT INTO ProjectConversationRead (id,conversationId,messageId,provider,engine,state,blockedConversationId,expiresAt)
        VALUES ('read','foreign-chat','own-message','CHATGPT','RESPONSES','RUNNING','foreign-chat',CURRENT_TIMESTAMP);
      INSERT INTO JourneyStageVersion (id,targetProjectId,stageKey,version,insertionPoint,definitionJson,definitionHash)
        VALUES ('version','first','fixture',1,'BEFORE_EXECUTION','{}','synthetic-hash');
      INSERT INTO JourneyStagePin (id,targetProjectId,journeyId,insertionPoint,stageVersionId)
        VALUES ('pin','second','missing-journey','AFTER_RESULTS','version');
      INSERT INTO QualityJourneyManagedWorkerWait (journeyId,targetProjectId,expectedStateHash)
        VALUES ('missing-journey','first','synthetic-hash');
    `)
  })
  assert.deepEqual(finding(run(broken), 'KNOWN_REFERENCE_SCOPE_CHECK', 'unsupported').counts, {
    conversationReads: 1,
    stagePins: 1,
    workerWaits: 1,
  })
  assert.equal(finding(run(broken), 'STAGE_VERSION_SEAL_AND_INSERTION_POINT', 'unsupported').counts.invalid, 1)
  assert.equal(finding(run(broken), 'WORKER_SLOT_AND_WAIT_LINEAGE', 'unsupported').counts.unresolved, 1)
  const stage = {
    title: 'Readiness review',
    insertionPoint: 'BEFORE_EXECUTION',
    behavior: { kind: 'EVIDENCE_REVIEW', input: 'READINESS', output: 'FINDING' },
    presentation: { layout: 'SUMMARY' },
  }
  const correctlySealed = variant('exact-stage-seal', db => {
    db.prepare(
      `INSERT INTO JourneyStageVersion
      (id,targetProjectId,stageKey,version,insertionPoint,definitionJson,definitionHash)
      VALUES ('version','first','fixture',1,'BEFORE_EXECUTION',?,?)`,
    ).run(JSON.stringify(stage), 'sha256:' + sha256(canonicalOperationJson(stage)))
  })
  assert.equal(finding(run(correctlySealed), 'STAGE_VERSION_SEAL_AND_INSERTION_POINT', 'verified').counts.snapshots, 1)
})

test('typed chat census checks selected-project identity and reports unsupported reference kinds', () => {
  const fixture = variant('typed-chat', db => {
    db.exec(`
      INSERT INTO ProjectConversation (id,targetProjectId,title,updatedAt) VALUES ('chat','first','Local',CURRENT_TIMESTAMP);
      INSERT INTO ProjectConversationMessage (id,conversationId,ordinal,role,content,turnId)
        VALUES ('m','chat',1,'APPRAISE','Synthetic reply','turn');
    `)
    db.prepare('UPDATE ProjectConversationMessage SET recordsJson=?').run(
      JSON.stringify([
        { kind: 'TEST_SUITE', id: 'suite' },
        { kind: 'TEST_SUITE', id: 'other-suite' },
        { kind: 'TEST_SUITE', id: 'offer', destination: 'create' },
        { kind: 'CASE_TEMPLATE', id: 'unclassified' },
        { kind: 'REPORT', id: 'invalid', reportStepId: {} },
      ]),
    )
  })
  assert.deepEqual(finding(run(fixture), 'TYPED_CHAT_REFERENCE_IDENTITIES', 'unsupported').counts, {
    checked: 1,
    routes: 1,
    malformed: 1,
    unresolvedOrForeign: 1,
    unsupported: 1,
    bounded: true,
  })
})

test('an annotation with an unrelated run attempt never qualifies the selected report evidence', () => {
  const fixture = variant('invalid-annotation', db => {
    db.exec(`
      PRAGMA foreign_keys = OFF;
      INSERT INTO TestRun (id,name,runId,updatedAt,completedAt,environmentId,targetProjectId)
        VALUES ('run','Retained run','run-display',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,'missing-environment','first');
      INSERT INTO Report (id,name,updatedAt,testRunId,targetProjectId) VALUES ('report','Retained report',CURRENT_TIMESTAMP,'run','first');
      INSERT INTO ReportFeature (id,reportId,name,uri,line,keyword,updatedAt)
        VALUES ('feature','report','Feature','fixture',1,'Feature',CURRENT_TIMESTAMP);
      INSERT INTO ReportScenario (id,reportFeatureId,name,line,keyword,type,cucumberId,updatedAt)
        VALUES ('scenario','feature','Scenario',1,'Scenario','scenario','fixture',CURRENT_TIMESTAMP);
      INSERT INTO ReportStep (id,reportScenarioId,keyword,name,status,duration,"order",updatedAt)
        VALUES ('step','scenario','THEN','Expected title','FAILED','0',0,CURRENT_TIMESTAMP);
    `)
    const evidenceKey = 'sha256:' + 'a'.repeat(64)
    db.prepare(
      `INSERT INTO ReportFailureExplanation (id,reportStepId,evidenceKey,explanationJson) VALUES ('annotation','step',?,?)`,
    ).run(
      evidenceKey,
      JSON.stringify({
        sources: {
          reportId: 'report',
          reportStepId: 'step',
          testRunId: 'run',
          attemptId: 'foreign-or-missing',
          evidenceReceiptId: 'receipt',
          reportHash: evidenceKey,
          scenarioRevisionId: 'revision',
          approvedStepId: 'approved-step',
          approvalId: 'approval',
        },
      }),
    )
  })
  assert.equal(
    finding(run(fixture), 'RETAINED_ANNOTATION_IDENTITIES_AND_RECEIPT_METADATA', 'unsupported').counts
      .unresolvedOrForeign,
    1,
  )
})

test('exported report bytes require an unambiguous scoped run, attempt and sealed receipt', () => {
  const bytes = Buffer.from('[{"name":"Fixture report"}]')
  const digest = 'sha256:' + 'a'.repeat(64)
  const hash = value => 'sha256:' + sha256(canonicalOperationJson(value))
  const artifacts = [{ kind: 'report', contentHash: 'sha256:' + sha256(bytes), size: bytes.length }]
  const evidence = {
    schemaVersion: 'appraise.quality-journey/v1',
    targetProjectId: 'first',
    journeyId: 'fixture',
    cycleId: 'cycle',
    executionCycleId: 'execution',
    preparedCapsuleId: 'prepared',
    preparedCapsulesHash: digest,
    environmentSnapshotHash: digest,
    testRunId: 'run',
    runId: 'public-run',
    runtimeCapsuleId: 'capsule',
    runtimeCapsuleHash: digest,
    manifestHash: digest,
    attemptId: 'attempt',
    status: 'COMPLETED',
    result: 'FAILED',
    evidenceHealth: 'valid',
    missingArtifacts: [],
    artifacts,
  }
  const fixture = variant('sealed-report', db => {
    // Synthetic historical rows with a seal solely for verifying offline attribution. This is not coverage evidence.
    db.exec(`
      INSERT INTO Environment (id,name,baseUrl,targetProjectId,updatedAt)
        VALUES ('environment','Report fixture','http://127.0.0.1:9','first',CURRENT_TIMESTAMP);
      INSERT INTO QualityJourney (id,targetProjectId,rootIdempotencyKey,rootRequestHash,activeCycleId,stateHash,updatedAt)
        VALUES ('fixture','first','fixture','${digest}','cycle','${digest}',CURRENT_TIMESTAMP);
      INSERT INTO QualityJourneyCycle (id,journeyId,sequence) VALUES ('cycle','fixture',1);
      INSERT INTO TestRun (id,name,runId,updatedAt,completedAt,environmentId,targetProjectId,status,result,evidenceHealth,
                           intent,environmentSnapshotJson,environmentSnapshotHash,environmentSnapshotVersion)
        VALUES ('run','Report fixture','public-run',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,'environment','first',
                'COMPLETED','FAILED','valid','QUALITY_JOURNEY','{}','${digest}',1);
      INSERT INTO Report (id,name,updatedAt,testRunId,targetProjectId)
        VALUES ('report','Report fixture',CURRENT_TIMESTAMP,'run','first');
      INSERT INTO RuntimeCapsule (id,targetProjectId,testRunId,validationHash,capsuleHash,manifestHash,manifestJson,storagePath,updatedAt)
        VALUES ('capsule','first','run','${digest}','${digest}','${digest}','{}','ignored',CURRENT_TIMESTAMP);
      INSERT INTO RuntimeCapsuleExecutionAttempt
        (id,testRunId,capsuleId,receiptHash,preflightResultJson,preflightResultHash,preflightCheckedAt,ownerToken,updatedAt)
        VALUES ('attempt','run','capsule','${digest}','{}','${digest}',CURRENT_TIMESTAMP,'fixture',CURRENT_TIMESTAMP);
      INSERT INTO QualityJourneyExecutionCycle
        (id,journeyId,targetProjectId,cycleId,preparedCapsulesJson,preparedCapsulesHash,environmentId,
         environmentSnapshotJson,environmentSnapshotHash,environmentSnapshotVersion,targetFingerprint,stateHash,idempotencyKey,requestHash)
        VALUES ('execution','fixture','first','cycle','[{"preparedCapsuleId":"prepared"}]',
                '${digest}','environment','{}','${digest}',1,'fixture','${digest}','fixture','${digest}');
      INSERT INTO QualityJourneyExecutionTestRun (id,executionCycleId,preparedCapsuleId,testRunId,runId)
        VALUES ('binding','execution','prepared','run','public-run');`)
    db.prepare(
      `INSERT INTO QualityJourneyExecutionEvidenceReceipt
      (id,executionCycleId,testRunId,runtimeBytesHash,receiptHash,evidenceJson)
      VALUES ('receipt','execution','run',?,?,?)`,
    ).run(hash(artifacts), hash(evidence), JSON.stringify(evidence))
  })
  const exportPath = join(scratch, 'report-export')
  mkdirSync(exportPath)
  const reportPath = join(exportPath, 'receipt.json')
  const code = 'HISTORICAL_REPORT_RECEIPT_AND_EXPORTED_BYTES'
  const report = run(fixture)
  assert.equal(finding(report, code, 'not_yet_inventoried').counts.exportAbsent, 1)
  const excluded = finding(report, 'CLEAN_PROFILE_V2_EXCLUDED_TABLE_PRESENCE', 'unsupported')
  assert.ok(excluded.occupied.includes('RuntimeCapsule'))
  assert.ok(excluded.occupied.includes('RuntimeCapsuleExecutionAttempt'))
  assert.ok(excluded.occupied.includes('Report'))
  const withExport = () => run(fixture, 'first', '--artifact-export', exportPath)
  writeFileSync(reportPath, bytes)
  assert.equal(finding(withExport(), code, 'verified').counts.exportedBytesMatched, 1)
  writeFileSync(reportPath, Buffer.alloc(bytes.length, 'x'))
  assert.equal(finding(withExport(), code, 'unsupported').counts.exportUnreadableOrChanged, 1)
  rmSync(reportPath)
  const alternate = join(scratch, 'report-alias.json')
  writeFileSync(alternate, bytes)
  symlinkSync(alternate, reportPath)
  assert.equal(finding(withExport(), code, 'unsupported').counts.exportUnreadableOrChanged, 1)
  const db = new DatabaseSync(fixture)
  db.exec(`INSERT INTO Report (id,name,updatedAt,testRunId,targetProjectId)
    VALUES ('duplicate','Ambiguous receipt',CURRENT_TIMESTAMP,'run','first')`)
  db.close()
  assert.equal(finding(withExport(), code, 'unsupported').counts.ambiguousReport, 2)
})
