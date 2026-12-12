import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PrismaClient } from '@prisma/client'
import { expect, it, vi } from 'vitest'
import { previewJourneyStageForPublication, publishJourneyStage } from '@/services/coordinator/journey-stage-registry'
import { getIdentifierTagByPrefix } from '@/lib/tag-filters'
import { ensureTestSuiteIdentifierTags } from '@/lib/test-suite-identifier-service'
import { listTestSuites, getTestSuiteByIdOrThrow } from '@/services/test-suite/test-suite-service'
import { workspaceRecordHref } from '@/lib/conversation/workspace-records'
import { copyMigratedTestDatabase, createTargetProjectFixture } from '@/test/migrated-test-database'

const fixture = vi.hoisted(() => ({ db: undefined as PrismaClient | undefined }))
vi.mock('@/config/db-config', () => ({
  get default() {
    return fixture.db
  },
}))
import { appendConversationTurn } from './conversation-service'
import { bindProjectChatTools } from './project-chat-tools'
import { confirmSuiteOffer } from './suite-creation'

it('returns exact, isolated read evidence and offers a real suite editor before an explicit human save', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'appraise-chat-registry-'))
  const database = join(workspace, 'tool-proof.db')
  await copyMigratedTestDatabase(database)
  const db = new PrismaClient({ datasources: { db: { url: `file:${database}?connection_limit=1` } } })
  fixture.db = db
  try {
    for (const id of ['tool-alpha', 'tool-beta']) {
      await createTargetProjectFixture(db, {
        id,
        kind: 'LOCAL_WORKSPACE',
        canonicalIdentity: `path:${workspace}/${id}`,
        canonicalPath: `${workspace}/${id}`,
        fingerprint: id,
        displayName: id,
      })
      await db.module.create({ data: { id: `module-${id}`, name: 'Checkout', targetProjectId: id } })
    }
    await db.testCase.createMany({
      data: [
        ...Array.from({ length: 12 }, (_, i) => ({
          id: `scenario-${i}`,
          targetProjectId: 'tool-alpha',
          title: `Scenario ${i}`,
          description: 'Synthetic',
        })),
        {
          id: 'archived',
          targetProjectId: 'tool-alpha',
          title: 'Archived scenario',
          description: '',
          archivedAt: new Date(),
        },
      ],
    })
    const alpha = bindProjectChatTools('tool-alpha')
    const beta = bindProjectChatTools('tool-beta')
    expect(alpha.definitions.every(tool => tool.strict && Object.keys(tool.parameters).length > 0)).toBe(true)
    expect(alpha.definitions.map(tool => tool.name)).toContain('preview_published_stage')
    const count = await alpha.execute('saved_scenario_inventory', '{}')
    expect(count).toMatchObject({
      status: 'ok',
      result: { text: 'This project has 12 saved test scenarios.' },
      projection: { status: 'local_only' },
    })
    expect(await beta.execute('saved_scenario_inventory', '{}')).toMatchObject({
      status: 'ok',
      result: { text: 'This project has 0 saved test scenarios.' },
    })
    expect(await bindProjectChatTools('absent-project').execute('saved_scenario_inventory', '{}')).toEqual({
      status: 'scope_unavailable',
    })
    const minimal = bindProjectChatTools('tool-alpha', {
      approvedMinimalTools: ['saved_scenario_inventory', 'open_workspace_collection'],
    })
    expect(await minimal.execute('saved_scenario_inventory', '{}')).toMatchObject({
      status: 'ok',
      projection: { status: 'ok', data: { savedScenarioCount: 12 } },
    })
    const discovery = await minimal.execute('find_saved_workspace_records', '{"kind":"TEST_CASE","query":"Scenario"}')
    expect(discovery).toMatchObject({ status: 'ok', projection: { status: 'local_only' } })
    if (discovery.status !== 'ok') throw new Error('Expected records')
    expect(discovery.result.records).toHaveLength(8)
    expect(discovery.result.records.every(record => record.id !== 'archived')).toBe(true)
    expect(
      await beta.execute('review_saved_workspace_record', '{"kind":"TEST_CASE","recordId":"scenario-0"}'),
    ).toMatchObject({
      status: 'ok',
      result: { records: [] },
      projection: { status: 'local_only' },
    })
    expect(alpha.capabilities).toContainEqual({
      name: 'draft_test_suite',
      kind: 'editable draft',
      output: 'local only',
    })
    const read = vi.spyOn(db.testCase, 'count')
    for (const input of ['{', '{"projectId":"tool-beta"}', '{"filter":{"archivedAt":null}}']) {
      expect(await alpha.execute('saved_scenario_inventory', input)).toEqual({ status: 'invalid' })
    }
    expect(await alpha.execute('open_workspace_collection', '{"area":"/api/internal/coordinator"}')).toEqual({
      status: 'invalid',
    })
    expect(await alpha.execute('create_run', '{}')).toEqual({ status: 'invalid' })
    expect(read).not.toHaveBeenCalled()
    read.mockRejectedValueOnce(new Error('private database diagnostic'))
    expect(await alpha.execute('saved_scenario_inventory', '{}')).toEqual({ status: 'unavailable' })
    read.mockRestore()

    const navigation = await alpha.execute('open_workspace_collection', '{"area":"scenarios"}')
    if (navigation.status !== 'ok') throw new Error('Expected a scoped link')
    expect(workspaceRecordHref('tool-alpha', navigation.result.records[0]!)).toBe('/test-cases?project=tool-alpha')
    const exportArea = await minimal.execute('open_workspace_collection', '{"area":"export_ci"}')
    if (exportArea.status !== 'ok') throw new Error('Expected export handoff')
    expect(exportArea.projection).toEqual({ status: 'ok', data: { area: 'export_ci' } })
    expect(workspaceRecordHref('tool-alpha', exportArea.result.records[0]!)).toBe(
      '/collaboration/export-ci?project=tool-alpha',
    )
    expect(await minimal.execute('open_new_record_editor', '{"area":"runs"}')).toEqual({ status: 'invalid' })
    const draft = await minimal.execute('draft_test_suite', '{"name":"Checkout edge cases"}')
    if (draft.status !== 'ok') throw new Error('Expected a real editor offer')
    expect(draft.projection).toEqual({ status: 'local_only' })
    expect(await db.testSuite.count()).toBe(0)
    const saved = await appendConversationTurn(
      {
        targetProjectId: 'tool-alpha',
        content: 'Please put together a suite named Checkout edge cases',
        idempotencyKey: randomUUID(),
        reply: { content: draft.result.text, records: draft.result.records },
      },
      db,
    )
    const scope = {
      targetProjectId: 'tool-alpha',
      conversationId: saved.conversation.id,
      messageId: saved.messages[1]!.id,
    }
    await expect(
      confirmSuiteOffer(
        { ...scope, targetProjectId: 'tool-beta' },
        {
          name: 'Foreign draft',
          moduleId: 'module-tool-beta',
        },
        db,
      ),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await confirmSuiteOffer(scope, { name: 'Checkout reviewed', moduleId: 'module-tool-alpha' }, db)
    await confirmSuiteOffer(scope, { name: 'Checkout reviewed', moduleId: 'module-tool-alpha' }, db)
    expect(await db.testSuite.findMany({ select: { name: true, targetProjectId: true } })).toEqual([
      { name: 'Checkout reviewed', targetProjectId: 'tool-alpha' },
    ])
    // Simulate a row that lacks both guarded coverage and a suite identifier.
    await db.testSuite.create({
      data: {
        id: 'incomplete-suite',
        name: 'Imported suite',
        targetProjectId: 'tool-alpha',
        moduleId: 'module-tool-alpha',
      },
    })
    await expect(ensureTestSuiteIdentifierTags(['incomplete-suite'], 'tool-alpha')).rejects.toMatchObject({
      code: 'CONFLICT',
      details: { protocol: 'M06_SHARED_RESOURCE_V1', reason: 'DOMAIN_COVERAGE_INCOMPLETE_OR_CORRUPT' },
    })
    const projectSuites = await listTestSuites('tool-alpha')
    expect(projectSuites.map(suite => suite.name).sort()).toEqual(['Checkout reviewed', 'Imported suite'])
    const reviewedSuite = projectSuites.find(suite => suite.name === 'Checkout reviewed')
    expect(getIdentifierTagByPrefix(reviewedSuite?.tags ?? [], 'ts_')).toBeDefined()
    expect(projectSuites.find(suite => suite.id === 'incomplete-suite')?.tags).toEqual([])
    expect(await listTestSuites('tool-beta')).toEqual([])
    await expect(getTestSuiteByIdOrThrow('incomplete-suite', 'tool-alpha')).rejects.toMatchObject({ code: 'CONFLICT' })
    const definition = {
      title: 'Private stage title',
      insertionPoint: 'AFTER_RESULTS',
      behavior: { kind: 'EVIDENCE_REVIEW', input: 'RUN_EVIDENCE', output: 'FINDING' },
      presentation: { layout: 'SUMMARY' },
    }
    const stageFixture = 'RESULT_FAILED'
    const nativePreview = previewJourneyStageForPublication(definition, stageFixture)
    const publication = {
      targetProjectId: 'tool-alpha',
      stageKey: 'release-review',
      expectedVersion: 0,
      definition,
      fixture: stageFixture,
      previewHash: nativePreview.previewHash,
    }
    const version = await publishJourneyStage(publication, db)
    const request = { stageVersionId: version.id, definitionHash: version.definitionHash, fixture: stageFixture }
    const preview = await minimal.execute('preview_published_stage', JSON.stringify(request))
    expect(preview).toMatchObject({
      status: 'ok',
      result: { text: expect.stringContaining('Private stage title') },
      projection: { status: 'local_only' },
    })
    expect(await beta.execute('preview_published_stage', JSON.stringify(request))).toEqual({ status: 'invalid' })
    expect(
      await alpha.execute(
        'preview_published_stage',
        JSON.stringify({
          ...request,
          definitionHash: `sha256:${'0'.repeat(64)}`,
        }),
      ),
    ).toEqual({ status: 'invalid' })
    const nextDefinition = { ...definition, title: 'Updated stage' }
    await expect(
      publishJourneyStage(
        {
          ...publication,
          definition: nextDefinition,
          previewHash: previewJourneyStageForPublication(nextDefinition, stageFixture).previewHash,
        },
        db,
      ),
    ).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(await db.journeyStageVersion.count()).toBe(1)
    expect(await db.journeyStagePin.count()).toBe(0)
    expect(await db.qualityJourneyExecutionConsent.count()).toBe(0)
    expect(await db.testRun.count()).toBe(0)
  } finally {
    await db.$disconnect()
    await rm(workspace, { recursive: true, force: true })
  }
}, 120_000)
