import { once } from 'node:events'
import { canonicalContractJson } from '@/lib/catalog-contracts'
import { expect, it, vi } from 'vitest'
import { getQualityJourney } from './quality-journey-service'
import { trustedHumanCoordinatorSession } from './quality-journey-coordinator-session'
import { setupManagedDiscoveryFixture } from '@/test/managed-discovery-fixture'
const plan = vi.hoisted(() => ({ account: 'a'.repeat(64), token: 'fixture-only' }))
vi.mock('@/services/provider-connection/chatgpt-connection-service', () => ({
  isChatGptConnectionSupported: () => true,
  chatGptConnection: {
    readLookupProfile: async () => (plan.token ? { key: plan.account } : undefined),
    readLookupAccessToken: async (key: string) => (key === plan.account ? plan.token : undefined),
  },
}))

const sender = vi.hoisted(() => ({ run: vi.fn(), verify: vi.fn(), claudeRun: vi.fn(), claudeBind: vi.fn() }))
vi.mock('@/lib/quality-journey/codex-app-server/managed-analysis-sender', () => ({
  runManagedAnalysis: sender.run,
  observeManagedAnalysisCleanup: () => ({ state: 'UNKNOWN' }),
  verifyManagedAnalysisExecutable: sender.verify,
  inspectManagedCodexPrerequisites: async () => {
    await sender.verify()
    return { usableForDispatch: true, state: 'candidate' }
  },
  classifyManagedAnalysisFailure: () => 'Native send UNKNOWN',
}))
vi.mock(import('@/services/provider-connection/claude-code-journey-sender'), async importOriginal => ({
  ...(await importOriginal()),
  bindClaudeCodeJourneySender: sender.claudeBind,
}))
const { discoveryReady } = setupManagedDiscoveryFixture(sender, plan)

it('recovers an interrupted first navigation automatically and bounds retries across reloads', async () => {
  const { readJourneyDesigner, saveJourneyDesigner } = await import('./journey-design-service')
  const f = await discoveryReady(null, [], 'new')
  expect(await readJourneyDesigner(f.scope, f.client)).toMatchObject({ status: 'AUTHORIZE', version: 0 })
  expect(await readJourneyDesigner({ ...f.scope, targetProjectId: 'unrelated' }, f.client)).toBeNull()
  const launch = vi.spyOn(await import('./journey-observer-runtime'), 'startJourneyObserver').mockResolvedValue({
    page: {} as import('playwright').Page,
    close: vi.fn(),
  })
  const observe = vi
    .spyOn(await import('./journey-observer'), 'observeJourney')
    .mockImplementation(async (_page, _scope, _plan, hooks) => {
      await hooks.before({ probeId: 'stock', action: 'navigate', step: 1 })
      throw new Error('Lost navigation acknowledgement')
    })
  try {
    await expect(
      saveJourneyDesigner(
        {
          ...f.input,
          version: 0,
          command: {
            type: 'authorize',
            environmentId: 'discovery-env',
            allowSearch: false,
            probes: [
              {
                kind: 'inspect',
                id: 'stock',
                route: '/checkout',
                expected: 'Card checkout',
                requirementIds: ['REQ-PAYMENT'],
              },
            ],
          },
        },
        f.client,
      ),
    ).rejects.toThrow('Inspection stopped')
    const reloaded = await readJourneyDesigner(f.scope, f.client)
    expect(reloaded).toMatchObject({ status: 'ATTENTION', automatic: true, interruptedPage: '/checkout' })
    await expect(
      saveJourneyDesigner({ ...f.input, version: reloaded!.version, command: { type: 'resume' } }, f.client),
    ).rejects.toThrow('Reload')
    expect(launch).toHaveBeenCalledTimes(1)
    const { continueAppManagedJourney, readAppManagedJourneyContinuation } =
      await import('./app-managed-progression-service')
    for (const attempt of [2, 3]) {
      const next = await readAppManagedJourneyContinuation(f.input, f.client)
      if (next?.role !== 'DESIGN_INSPECTION') throw new Error('Expected automatic design recovery')
      await expect(continueAppManagedJourney(f.input, f.client)).rejects.toThrow('Inspection stopped')
      expect(launch).toHaveBeenCalledTimes(attempt)
      await expect(
        saveJourneyDesigner({ ...f.input, version: next.version, command: { type: 'automatic' } }, f.client),
      ).rejects.toThrow()
    }
    expect(await readJourneyDesigner(f.scope, f.client)).toMatchObject({ automatic: false, retryInspection: true })
    expect(await readAppManagedJourneyContinuation(f.input, f.client)).toBeNull()
    expect(launch).toHaveBeenCalledTimes(3)
    expect((await getQualityJourney(f.scope, f.client)).journey.stateHash).toBe(f.input.expectedStateHash)
  } finally {
    observe.mockRestore()
    launch.mockRestore()
  }
})

it('returns approved criteria without a design to review and refuses the same dead end again', async () => {
  const { readJourneyDesigner } = await import('./journey-design-service')
  const { changeApprovedCriteria } = await import('./journey-criteria-change')
  const { saveBrowserRecord, grantAnalysisBrowser, readBrowserGrant } = await import('./analysis-browser-grant')
  const { startAppManagedAnalysis } = await import('./app-managed-analysis-service')
  const { decideQualityJourneyAnalysis, requestQualityJourneyAnalysisRevision } =
    await import('./quality-journey-analysis-service')
  const origin = 'http://127.0.0.1:44081'
  const f = await discoveryReady(null, ['/catalog'], 'new', origin, false, 'Other address')
  const state = async () => (await getQualityJourney(f.scope, f.client)).journey
  const revision = await f.client.qualityJourneyRevision.findUniqueOrThrow({
    where: { id: (await state()).activeRevisionIds.journey },
  })
  await grantAnalysisBrowser(
    f.client,
    f.scope,
    { environmentIds: ['discovery-env'], objective: 'Browse the catalog' },
    revision.contentHash,
  )
  const grant = await readBrowserGrant(f.client, f.scope)
  await saveBrowserRecord(f.client, f.scope, grant!.cycleId, 'ANALYSIS_BROWSER_RESULT', {
    grantHash: grant!.hash,
    pages: [
      {
        observed: true,
        path: '/catalog',
        controls: [{ role: 'button', name: 'Browse', region: 'main', enabled: true }],
      },
    ],
  })
  const unsupported = [{ key: 'obligation:OBL-PAYMENT', statement: 'Click “Other address” in the main area.' }]
  expect(await readJourneyDesigner(f.scope, f.client)).toMatchObject({
    status: 'AUTHORIZE',
    automatic: false,
    canReviseCriteria: true,
    criteriaCheck: { unsupported },
  })
  await changeApprovedCriteria({ ...f.input, version: 0, feedback: 'Use Browse instead.' }, f.client)
  expect(await state()).toMatchObject({ stage: 'ANALYSIS' })
  expect(await f.client.qualityJourneyDiscoveryRevision.findUnique({ where: { id: f.discovery.id } })).toMatchObject({
    status: 'SUPERSEDED',
  })

  // Each round is a new analyzer task that must carry the person's request.
  const revise = async (round: number, control: string, request: string) => {
    sender.run.mockImplementationOnce(async (prompt: string) => {
      expect(prompt).toContain(request)
      const task = JSON.parse(prompt.split('\n\n').find(part => part.startsWith('{'))!)
      const charter = task.followup.predecessor.data
      return JSON.stringify({
        toolName: 'quality_journey_analysis_submit',
        arguments: {
          idempotencyKey: task.submissionIdempotencyKey,
          predecessorAnalysisRevisionId: task.followup.predecessorAnalysisRevisionId,
          charter: {
            charterId: 'charter-' + round,
            analysisRevisionId: 'revision-' + round,
            cycleId: charter.cycleId,
            requirementRevisionId: charter.requirementRevisionId,
            objectives: charter.objectives,
            scope: charter.scope,
            actors: charter.actors,
            requirements: charter.requirements,
            obligations: [{ ...charter.obligations[0], statement: `Click “${control}” in the main area.` }],
            constraints: charter.constraints,
            assumptions: charter.assumptions,
            risks: charter.risks,
            acceptanceSignals: charter.acceptanceSignals,
            retiredRequirementIds: [],
            questions: [],
            resolvedQuestionAnswerIds: [],
          },
        },
      })
    })
    await startAppManagedAnalysis({ ...f.scope, expectedStateHash: (await state()).stateHash }, f.client)
    const journey = await state()
    expect(journey.stage).toBe('ANALYSIS_REVIEW')
    const { artifactId, artifactRevisionId, contentHash } =
      await f.client.qualityJourneyAnalysisRevision.findFirstOrThrow({
        where: { journeyId: f.scope.journeyId, artifactRevisionId: 'revision-' + round },
      })
    return {
      reviewHash: journey.analysisReviewHash,
      reviewed: { artifactRevisionId, contentHash },
      command: (command: string, payload: object) => ({
        schemaVersion: 'appraise.quality-journey/v1',
        ...f.scope,
        actor: 'USER',
        command,
        commandId: command + round,
        idempotencyKey: command + round,
        expectedStateHash: journey.stateHash,
        inputArtifactRefs: [
          { kind: 'ANALYSIS_CHARTER_REVISION', artifactId, revisionId: artifactRevisionId, contentHash },
        ],
        payload,
      }),
    }
  }
  const approve = ({ command, reviewed }: Awaited<ReturnType<typeof revise>>, discoveryTargetUrl?: string) =>
    decideQualityJourneyAnalysis(
      command('DECIDE_ANALYSIS', {
        revisionId: reviewed.artifactRevisionId,
        contentHash: reviewed.contentHash,
        decision: 'APPROVED',
        ...(discoveryTargetUrl && { discoveryTargetUrl }),
      }),
      f.client,
      trustedHumanCoordinatorSession,
    )

  const second = await revise(2, 'Another address', 'Use Browse instead.')
  expect(await readJourneyDesigner(f.scope, f.client)).toMatchObject({
    status: 'WAITING',
    canReviseCriteria: false,
    criteriaCheck: { unsupported: [{ statement: 'Click “Another address” in the main area.' }] },
  })
  await expect(approve(second)).rejects.toThrow('Appraise can’t check every criterion')
  expect((await state()).stage).toBe('ANALYSIS_REVIEW')
  await requestQualityJourneyAnalysisRevision(
    {
      expectedReviewHash: second.reviewHash,
      command: second.command('REQUEST_ANALYSIS_REVISION', {
        reviewedRevisionId: second.reviewed.artifactRevisionId,
        reviewedHash: second.reviewed.contentHash,
        feedback: 'Only click Browse.',
      }),
    },
    f.client,
    trustedHumanCoordinatorSession,
  )

  const third = await revise(3, 'Browse', 'Only click Browse.')
  expect(await readJourneyDesigner(f.scope, f.client)).toMatchObject({
    criteriaCheck: { pages: [origin + '/catalog'], unsupported: [] },
  })
  await expect(approve(third, origin + '/elsewhere')).rejects.toThrow(`Choose ${origin}/catalog`)
  await expect(approve(third)).resolves.toMatchObject({ outcome: 'COMMITTED', successorStage: 'DISCOVERY' })
  expect(await readJourneyDesigner(f.scope, f.client)).toMatchObject({
    automatic: true,
    canReviseCriteria: false,
  })
})

it('guards a sensitive design check before navigation and retries only a settled failure on the same approval', async () => {
  const { createServer } = await import('node:http')
  const { readJourneyDesigner, saveJourneyDesigner } = await import('./journey-design-service')
  const { readAppManagedJourneyContinuation } = await import('./app-managed-progression-service')
  const { saveBrowserRecord, grantAnalysisBrowser, readBrowserGrant } = await import('./analysis-browser-grant')
  const hits: string[] = []
  const server = createServer((req, res) => {
    hits.push(req.method + ' ' + req.url)
    if (req.url !== '/checkout') return res.writeHead(404).end()
    res
      .writeHead(200, { 'Content-Type': 'text/html' })
      .end(
        '<main><button><span>Card checkout</span></button></main>' +
          (hits.length <= 5
            ? '<script src="/missing.js"></script>'
            : '<img src="http://localhost:32198/blocked-by-policy.png">'),
      )
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const origin = 'http://127.0.0.1:' + (server.address() as import('node:net').AddressInfo).port
    const f = await discoveryReady(null, [], 'new', origin)
    const { journey } = await getQualityJourney(f.scope, f.client)
    const revision = await f.client.qualityJourneyRevision.findUniqueOrThrow({
      where: { id: journey.activeRevisionIds.journey },
    })
    await grantAnalysisBrowser(
      f.client,
      f.scope,
      { environmentIds: ['discovery-env'], objective: 'Check checkout' },
      revision.contentHash,
    )
    const grant = await readBrowserGrant(f.client, f.scope)
    await saveBrowserRecord(f.client, f.scope, grant!.cycleId, 'ANALYSIS_BROWSER_RESULT', {
      grantHash: grant!.hash,
      pages: [
        {
          observed: true,
          path: '/checkout',
          controls: [{ role: 'button', name: 'Card checkout', region: 'main', enabled: true }],
        },
      ],
    })
    const read = () => readJourneyDesigner(f.scope, f.client)
    const first = await read()
    expect(first?.permission?.page).toBe(origin + '/checkout')
    expect(await readAppManagedJourneyContinuation(f.input, f.client)).toBeNull()
    await expect(
      saveJourneyDesigner({ ...f.input, version: 0, command: { type: 'automatic' } }, f.client),
    ).rejects.toThrow('Confirm')
    expect(hits).toEqual([])
    await saveJourneyDesigner(
      { ...f.input, version: 0, command: { type: 'allowPage', fingerprint: first!.permission!.fingerprint } },
      f.client,
    )
    expect(await readAppManagedJourneyContinuation(f.input, f.client)).toMatchObject({
      role: 'DESIGN_INSPECTION',
      version: 1,
    })
    await saveJourneyDesigner({ ...f.input, version: 1, command: { type: 'automatic' } }, f.client)
    const failed = await read()
    expect(failed).toMatchObject({
      status: 'ATTENTION',
      retryInspection: true,
      questions: [],
      issues: [{ kind: 'technical', attempts: 3 }],
    })
    expect(await readAppManagedJourneyContinuation(f.input, f.client)).toBeNull()
    await saveJourneyDesigner({ ...f.input, version: failed!.version, command: { type: 'retryInspection' } }, f.client)
    const result = await read()
    expect(result?.status).toBe('READY')
    expect(result?.observations.at(-1)?.complete).toBe(true)
    expect(result?.checks.map(c => c.status)).toEqual(['UNRESOLVED', 'VERIFIED'])
    expect(hits).toEqual([...Array(3).fill(['GET /checkout', 'GET /missing.js']).flat(), 'GET /checkout'])
    const { defaultOperationDefinitions } = await import('@/lib/operation-catalog')
    const { readInternalDiscoveryAssignment } = await import('./quality-journey-discovery-service')
    const handler = defaultOperationDefinitions[0].handler
    const oldHash = handler.contentHash
    try {
      Object.assign(handler, { contentHash: 'sha256:' + 'c'.repeat(64) })
      expect(await read()).toMatchObject({ status: 'READY', discoveryRecovery: 'REFRESH' })
      await expect(readAppManagedJourneyContinuation(f.input, f.client)).rejects.toMatchObject({
        details: { staleDiscoveryRegistry: true },
      })
      const refresh = { ...f.input, version: result!.version, command: { type: 'refreshDiscovery' as const } }
      await expect(saveJourneyDesigner({ ...refresh, version: refresh.version - 1 }, f.client)).rejects.toThrow()
      expect(hits).toHaveLength(7)
      const nextHash = await saveJourneyDesigner(refresh, f.client)
      expect(nextHash).toBeTruthy()
      expect(nextHash).not.toBe(f.input.expectedStateHash)
      const after = await read()
      expect(after?.status).toBe('READY')
      expect(after?.discoveryRecovery).toBeUndefined()
      expect(after?.checks.at(-1)?.status).toBe('VERIFIED')
      await expect(saveJourneyDesigner(refresh, f.client)).rejects.toThrow()
      expect(hits).toHaveLength(8)
      const updated = await getQualityJourney(f.scope, f.client)
      expect(updated.journey.activeRevisionIds.analysis).toBe(journey.activeRevisionIds.analysis)
      expect(updated.journey.stateHash).toBe(nextHash)
      expect(
        await readAppManagedJourneyContinuation({ ...f.input, expectedStateHash: nextHash! }, f.client),
      ).toMatchObject({ role: 'SCOUT' })
      const active = await f.client.qualityJourney.findUniqueOrThrow({ where: { id: f.scope.journeyId } })
      for (const role of ['SCOUT', 'RESOURCE_EXPLORER'] as const) {
        const item = await f.client.qualityJourneyWorkItem.findFirstOrThrow({
          where: { ...f.scope, status: 'ELIGIBLE', role, id: { in: JSON.parse(active.activeWorkItemIdsJson) } },
        })
        await expect(readInternalDiscoveryAssignment(active, { ...item, role }, f.client)).resolves.toBeTruthy()
      }
    } finally {
      Object.assign(handler, { contentHash: oldHash })
    }
    expect(sender.run).not.toHaveBeenCalled()
  } finally {
    server.close()
  }
}, 30000)

it.each([true, false, 'discover'] as const)(
  'derives the approved search data in a signed-out browser when a post is available (%s)',
  async available => {
    const { createServer } = await import('node:http')
    const { readJourneyDesigner, saveJourneyDesigner, automaticDesignVersion } =
      await import('./journey-design-service')
    const { saveBrowserRecord, grantAnalysisBrowser, readBrowserGrant } = await import('./analysis-browser-grant')
    const hits: string[] = []
    let content = available
      ? '<article><h2>Apricot Jam</h2><p>Fresh marmalade recipes</p></article><article><h2>Pears</h2></article>'
      : '<h2>Latest posts</h2>'
    const server = createServer((req, res) => {
      hits.push(req.url!)
      if (req.url === '/missing.js') {
        res.writeHead(404).end()
        return
      }
      // Selection and empty-message discovery succeed. Only the following design navigation
      // fails, before a single field was filled.
      const missingScript = available && hits.length === 3 ? '<script src="/missing.js"></script>' : ''
      res.writeHead(200, { 'Content-Type': 'text/html' }).end(
        `<header><form><input type="search" aria-label="Search posts" name="q"><button>Search</button></form></header>
        ${missingScript}<main><section>${content}</section></main>
        <script>document.forms[0].onsubmit=e=>{e.preventDefault();const q=e.target.q.value.toLowerCase();document.querySelector('section').innerHTML=('apricot jam'.startsWith(q)||q==='marmalade')?'<article><h2>Apricot Jam</h2></article>':'<h2>No results found</h2>'}</script>`,
      )
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      const origin = 'http://127.0.0.1:' + (server.address() as import('node:net').AddressInfo).port
      const f = await discoveryReady(null, ['/'], 'new', origin, available === 'discover' ? 'discover' : 'post')
      const { journey } = await getQualityJourney(f.scope, f.client)
      const revision = await f.client.qualityJourneyRevision.findUniqueOrThrow({
        where: { id: journey.activeRevisionIds.journey },
      })
      await grantAnalysisBrowser(
        f.client,
        f.scope,
        { environmentIds: ['discovery-env'], objective: 'Check search' },
        revision.contentHash,
      )
      const grant = await readBrowserGrant(f.client, f.scope)
      await saveBrowserRecord(f.client, f.scope, grant!.cycleId, 'ANALYSIS_BROWSER_RESULT', {
        grantHash: grant!.hash,
        pages: [
          {
            observed: true,
            path: '/',
            controls: [
              { role: 'link', name: 'Explore', region: 'header', enabled: true },
              { role: 'searchbox', name: 'Search posts', region: 'header', enabled: true },
            ],
          },
        ],
      })
      const first = await readJourneyDesigner(f.scope, f.client)
      expect(first?.searchRequest).toBeUndefined()
      expect(first?.automatic).toBe(true)
      expect(await automaticDesignVersion(f.scope, f.client)).toBe(0)
      expect(hits).toEqual([])
      const run = { ...f.input, version: 0, command: { type: 'automatic' as const } }
      await saveJourneyDesigner(run, f.client)
      const checked = await readJourneyDesigner(f.scope, f.client)
      expect(await automaticDesignVersion(f.scope, f.client)).toBe(available ? undefined : checked?.version)
      if (available) {
        expect(checked?.probes[1].expected).toBe('No results found')
        const absent = checked?.probes[1].query
        expect(absent).toMatch(/^[a-z]{16}$/)
        expect(checked?.probes.map(p => p.query)).toEqual([
          'Apricot Jam',
          absent,
          'aPRICOT jAM',
          'Aprico',
          'A',
          absent + '?!',
          expect.stringMatching(/^.{80}$/),
          'marmalade',
        ])
        expect(checked?.checks.map(c => c.status)).toEqual(Array(8).fill('VERIFIED'))
        expect(checked?.status).toBe('READY')
        expect(hits.filter(p => p === '/missing.js')).toHaveLength(1)
        // The UI projection keeps only the latest 100 checkpoints.
        const actions = await f.client.journeyDesignCheckpoint.findMany({
          where: { journeyId: f.scope.journeyId, operation: { in: ['retry_inspection', 'submit'] } },
          select: { operation: true, status: true },
        })
        expect(actions.filter(c => c.operation === 'retry_inspection')).toEqual([
          { operation: 'retry_inspection', status: 'RETRY_1' },
        ])
        expect(actions.filter(c => c.operation === 'submit' && c.status === 'DONE')).toHaveLength(8)
        expect(actions.filter(c => c.operation === 'submit' && c.status === 'RESERVED')).toHaveLength(8)
        expect(JSON.stringify(checked)).not.toContain('Fresh marmalade recipes')
        if (available === 'discover') {
          const { defaultOperationDefinitions } = await import('@/lib/operation-catalog')
          const handler = defaultOperationDefinitions[0].handler
          const oldHash = handler.contentHash
          try {
            Object.assign(handler, { contentHash: 'sha256:' + 'a'.repeat(64) })
            expect((await readJourneyDesigner(f.scope, f.client))?.discoveryRecovery).toBe('REFRESH')
            const refreshed = await saveJourneyDesigner(
              { ...f.input, version: checked!.version, command: { type: 'refreshDiscovery' } },
              f.client,
            )
            expect(refreshed).toBeTruthy()
            const fresh = await readJourneyDesigner(f.scope, f.client)
            expect(fresh?.status).toBe('READY')
            expect(fresh?.discoveryRecovery).toBeUndefined()
            expect(fresh?.probes).toEqual(checked?.probes)
          } finally {
            Object.assign(handler, { contentHash: oldHash })
          }
        }
      } else {
        expect(checked?.searchRequest).toBeUndefined()
        expect(checked?.automatic).toBe(true)
        const { readAppManagedJourneyContinuation } = await import('./app-managed-progression-service')
        expect(await readAppManagedJourneyContinuation(f.input, f.client)).toMatchObject({
          role: 'DESIGN_INSPECTION',
          version: checked?.version,
        })
        expect(checked?.probes).toEqual([])
        expect(hits).toEqual(['/'])
        content =
          '<h1>Latest</h1><p>Featured <a href="/posts/1">Apricot Jam</a></p>' +
          '<a href="/posts/2"><h2>Apricot Jam</h2><p>unrelated content</p></a>' +
          '<a href="/posts/1"><h2>Apricot Jam</h2><p>Fresh marmalade recipes</p></a>'
        await saveJourneyDesigner({ ...f.input, version: checked!.version, command: { type: 'automatic' } }, f.client)
        const retried = await readJourneyDesigner(f.scope, f.client)
        expect(retried?.status).toBe('READY')
        expect(retried?.probes.at(-1)?.query).toBe('marmalade')
        expect(hits.every(h => h === '/')).toBe(true)
      }
      const before = hits.length
      await expect(saveJourneyDesigner(run, f.client)).rejects.toThrow()
      expect(hits).toHaveLength(before)
    } finally {
      server.close()
    }
  },
  90000,
)

it.each([false, true, 'mismatch'] as const)(
  'verifies seven independent search behaviors, isolating a blocked first case (%s)',
  async blockFirst => {
    const { createServer } = await import('node:http')
    const { readJourneyDesigner, saveJourneyDesigner } = await import('./journey-design-service')
    const { saveBrowserRecord, grantAnalysisBrowser, readBrowserGrant } = await import('./analysis-browser-grant')
    const hits: string[] = []
    const server = createServer((req, res) => {
      hits.push(req.url!)
      res
        .writeHead(200, { 'Content-Type': 'text/html' })
        .end(
          `<header><a href="/">Explore</a><form><input type="search" aria-label="Search posts" name="q"><button>Search</button></form></header><main><section></section></main><script>document.forms[0].onsubmit=e=>{e.preventDefault();if(${blockFirst === true && hits.length === 1}){fetch('/write',{method:'POST'});return}document.querySelector('section').innerHTML='apricot'.startsWith(e.target.q.value.toLowerCase())&& !${blockFirst === 'mismatch'}?'<a href="/">Apricot Jam</a>':'<h2>No posts found</h2>'}</script>`,
        )
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      const origin = 'http://127.0.0.1:' + (server.address() as import('node:net').AddressInfo).port
      const f = await discoveryReady(null, ['/'], 'new', origin, true)
      const { journey } = await getQualityJourney(f.scope, f.client)
      const revision = await f.client.qualityJourneyRevision.findUniqueOrThrow({
        where: { id: journey.activeRevisionIds.journey },
      })
      await grantAnalysisBrowser(
        f.client,
        f.scope,
        { environmentIds: ['discovery-env'], objective: 'Check search' },
        revision.contentHash,
      )
      const grant = await readBrowserGrant(f.client, f.scope)
      await saveBrowserRecord(f.client, f.scope, grant!.cycleId, 'ANALYSIS_BROWSER_RESULT', {
        grantHash: grant!.hash,
        pages: [
          {
            observed: true,
            path: '/',
            controls: [
              { role: 'link', name: 'Explore', region: 'header', enabled: true },
              { role: 'searchbox', name: 'Search posts', region: 'header', enabled: true },
            ],
          },
        ],
      })
      const first = await readJourneyDesigner(f.scope, f.client)
      expect(first).toMatchObject({
        status: 'AUTHORIZE',
        automatic: false,
        searchRequest: { label: 'Search posts', match: true, empty: true },
      })
      const match = { query: 'Apricot', expected: 'Apricot Jam' }
      await expect(
        saveJourneyDesigner({ ...f.input, version: 0, command: { type: 'searchExamples', match } }, f.client),
      ).rejects.toThrow('distinct public')
      expect(hits).toEqual([])
      await saveJourneyDesigner(
        {
          ...f.input,
          version: 0,
          command: { type: 'searchExamples', match, empty: { query: 'zzfixture', expected: 'No posts found' } },
        },
        f.client,
      )
      let checked = await readJourneyDesigner(f.scope, f.client)
      if (blockFirst === 'mismatch') {
        expect(checked).toMatchObject({ status: 'READY', retryInspection: false })
        expect(checked?.issues?.every(i => !i.open)).toBe(true)
        expect(checked?.checks.filter(c => c.status === 'ACTION_OBSERVED').length).toBeGreaterThan(0)
        const { readAppManagedJourneyContinuation } = await import('./app-managed-progression-service')
        expect(await readAppManagedJourneyContinuation(f.input, f.client)).toMatchObject({ role: 'SCOUT' })
        // Reproduce an unclaimed Journey saved before completed actions could carry findings.
        const saved = await f.client.journeyDesign.findFirstOrThrow({ where: f.scope })
        const stored = JSON.parse(saved.planJson!)
        for (const item of checked!.issues!) {
          delete stored.pins[item.probeId]
          await f.client.journeyDesignQuestion.create({
            data: {
              ...f.scope,
              id: 'previous-' + item.id,
              discoveryRevisionId: saved.discoveryRevisionId!,
              probeId: item.probeId,
              verificationId: item.id,
              prior: '',
              current: item.current,
              reason: item.reason,
              open: true,
            },
          })
        }
        await f.client.journeyDesign.update({
          where: { journeyId: f.scope.journeyId },
          data: { status: 'QUESTIONS', planJson: canonicalContractJson(stored) },
        })
        const { defaultOperationDefinitions } = await import('@/lib/operation-catalog')
        const handler = defaultOperationDefinitions[0].handler
        const prior = handler.contentHash
        try {
          Object.assign(handler, { contentHash: 'sha256:' + 'd'.repeat(64) })
          expect(await readJourneyDesigner(f.scope, f.client)).toMatchObject({ automatic: true })
          expect(await readAppManagedJourneyContinuation(f.input, f.client)).toMatchObject({
            role: 'DESIGN_INSPECTION',
          })
          await saveJourneyDesigner({ ...f.input, version: checked!.version, command: { type: 'automatic' } }, f.client)
          const updated = await getQualityJourney(f.scope, f.client)
          expect(updated.journey.activeRevisionIds.analysis).toBe(journey.activeRevisionIds.analysis)
          expect(await readJourneyDesigner(f.scope, f.client)).toMatchObject({
            status: 'READY',
            retryInspection: false,
          })
          expect(
            await readAppManagedJourneyContinuation(
              { ...f.input, expectedStateHash: updated.journey.stateHash },
              f.client,
            ),
          ).toMatchObject({ role: 'SCOUT' })
        } finally {
          Object.assign(handler, { contentHash: prior })
        }
        return
      }
      if (blockFirst) {
        expect(checked?.checks.map(c => c.status)).toEqual(['UNRESOLVED', ...Array(6).fill('VERIFIED')])
        expect(checked?.retryInspection).toBe(true)
        expect(hits.length).toBe(7)
        await saveJourneyDesigner(
          { ...f.input, version: checked!.version, command: { type: 'retryInspection' } },
          f.client,
        )
        checked = await readJourneyDesigner(f.scope, f.client)
        expect(hits.length).toBe(8)
      }
      expect(checked?.checks.filter(c => c.status === 'VERIFIED')).toHaveLength(7)
      expect(checked?.status).toBe('READY')
      expect(checked?.probes.map(p => p.query)).toEqual([
        'Apricot',
        'zzfixture',
        'aPRICOT',
        'Apri',
        'A',
        'zzfixture?!',
        expect.stringMatching(/^.{80}$/),
      ])
      expect(checked?.probes.map(p => p.criterionIndices)).toEqual(
        Array.from({ length: 7 }, (_, i) => [2 * i, 2 * i + 1]),
      )
      expect(hits.every(url => url === '/')).toBe(true)
    } finally {
      server.close()
    }
  },
  90000,
)

it.each(['Latest', 'Delete entry', 'Newest', 'Featured', 'Recent', 'Popular'])(
  'checks the managed interaction %s with permission only for consequences',
  async control => {
    const { createServer } = await import('node:http')
    const { readJourneyDesigner, saveJourneyDesigner, automaticDesignVersion } =
      await import('./journey-design-service')
    const { saveBrowserRecord, grantAnalysisBrowser, readBrowserGrant } = await import('./analysis-browser-grant')
    const exerciseRetry = control === 'Latest' || control === 'Featured'
    const hits: string[] = []
    const server = createServer((req, res) => {
      hits.push(req.method + ' ' + req.url)
      if (control === 'Popular') {
        res
          .writeHead(200, { 'Content-Type': 'text/html' })
          .end(
            req.method === 'POST'
              ? 'New catalog'
              : "<main><button onclick=\"fetch('/vote',{method:'POST'}).then(r=>r.text()).then(text=>document.querySelector('output').textContent=text)\">Popular</button><output></output></main>",
          )
        return
      }
      if ((control === 'Featured' && hits.length === 2) || (control === 'Recent' && hits.length <= 3)) {
        req.socket.destroy()
        return
      }
      res
        .writeHead(200, { 'Content-Type': 'text/html' })
        .end(
          (control === 'Newest' ? '<header><button>Newest</button></header>' : '') +
            (control === 'Featured' && hits.length === 1
              ? "<main><button onclick=\"fetch('/write',{method:'POST'})\">Featured</button></main>"
              : "<main><button onclick=\"document.querySelector('output').textContent='" +
                (exerciseRetry && hits.length === 1 ? 'Old catalog' : 'New catalog') +
                '\'">' +
                control +
                '</button><output></output></main>'),
        )
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      const origin = 'http://127.0.0.1:' + (server.address() as import('node:net').AddressInfo).port
      const f = await discoveryReady(null, ['/'], 'new', origin, false, control)
      const { journey } = await getQualityJourney(f.scope, f.client)
      const revision = await f.client.qualityJourneyRevision.findUniqueOrThrow({
        where: { id: journey.activeRevisionIds.journey },
      })
      await grantAnalysisBrowser(
        f.client,
        f.scope,
        { environmentIds: ['discovery-env'], objective: 'Browse the catalog' },
        revision.contentHash,
      )
      const grant = await readBrowserGrant(f.client, f.scope)
      await saveBrowserRecord(f.client, f.scope, grant!.cycleId, 'ANALYSIS_BROWSER_RESULT', {
        grantHash: grant!.hash,
        pages: [
          {
            observed: true,
            path: '/',
            controls: [
              { role: 'button', name: control, region: 'main', enabled: true },
              ...(control === 'Newest' ? [{ role: 'button', name: control, region: 'header', enabled: true }] : []),
            ],
          },
        ],
      })
      const read = () => readJourneyDesigner(f.scope, f.client)

      const first = await read()
      if (control === 'Newest') {
        expect(first?.targetChoice?.options).toHaveLength(2)
        expect(await automaticDesignVersion(f.scope, f.client)).toBeUndefined()
        const choice = first!.targetChoice!.options.find(o => o.label.startsWith('Page body'))!
        const choose = (fingerprint: string) =>
          saveJourneyDesigner({ ...f.input, version: 0, command: { type: 'chooseTarget', fingerprint } }, f.client)
        await expect(choose('sha256:' + 'a'.repeat(64))).rejects.toThrow()
        expect(hits).toEqual([])
        await choose(choice.fingerprint)
        expect(await read()).toMatchObject({ status: 'READY', probes: [{ region: 'main', fieldName: 'Newest' }] })
        expect(hits).toEqual(['GET /'])
        return
      }
      if (control === 'Delete entry') {
        expect(first?.permission?.action).toBeTruthy()
        expect(await automaticDesignVersion(f.scope, f.client)).toBeUndefined()
        expect(hits).toEqual([])
        await saveJourneyDesigner(
          { ...f.input, version: 0, command: { type: 'allowPage', fingerprint: first!.permission!.fingerprint } },
          f.client,
        )
      } else expect(first?.permission).toBeUndefined()
      const version = await automaticDesignVersion(f.scope, f.client)
      expect(version).toBe(control === 'Delete entry' ? 1 : 0)
      await saveJourneyDesigner({ ...f.input, version: version!, command: { type: 'automatic' } }, f.client)
      const { readAppManagedJourneyContinuation } = await import('./app-managed-progression-service')
      if (control === 'Popular') {
        const pending = await read()
        expect(pending?.permission?.once).toEqual('POST ' + origin + '/vote')
        expect(await automaticDesignVersion(f.scope, f.client)).toBeUndefined()
        const allow = (fingerprint: string) =>
          saveJourneyDesigner(
            { ...f.input, version: pending!.version, command: { type: 'allowEffect', fingerprint } },
            f.client,
          )
        await expect(allow('sha256:' + '0'.repeat(64))).rejects.toThrow()
        expect(hits).toEqual(['GET /'])
        await allow(pending!.permission!.fingerprint)
        expect((await read())?.status).toBe('READY')
        await expect(allow(pending!.permission!.fingerprint)).rejects.toThrow()
        expect(hits).toEqual(['GET /', 'GET /', 'POST /vote'])
        return
      }
      if (control === 'Recent') {
        const failed = await read()
        expect(failed).toMatchObject({
          status: 'ATTENTION',
          automatic: false,
          retryInspection: true,
          issues: [{ kind: 'technical', attempts: 3, reason: 'DOCUMENT_UNAVAILABLE' }],
        })
        expect(await readAppManagedJourneyContinuation(f.input, f.client)).toBeNull()
        expect(hits).toHaveLength(3)
        await saveJourneyDesigner(
          { ...f.input, version: failed!.version, command: { type: 'retryInspection' } },
          f.client,
        )
      }
      if (exerciseRetry) {
        const finding = await read()
        if (control === 'Latest') {
          expect(finding).toMatchObject({
            status: 'READY',
            retryInspection: false,
            questions: [],
            issues: [{ kind: 'regression', reason: 'SIGNAL_NOT_FOUND', open: false }],
            checks: [{ status: 'ACTION_OBSERVED' }],
          })
          expect(await readAppManagedJourneyContinuation(f.input, f.client)).toMatchObject({ role: 'SCOUT' })
          expect(hits).toEqual(['GET /'])
          return
        }
        expect(finding).toMatchObject({ status: 'ATTENTION', questions: [], retryInspection: true })
        expect(await automaticDesignVersion(f.scope, f.client)).toBeUndefined()
        expect(hits).toEqual(['GET /'])
        if (control === 'Featured') {
          const { hashCanonical } = await import('@/lib/quality-journey/analysis-contracts')
          const { checkpoint } = await import('./journey-design-knowledge')
          const design = await f.client.journeyDesign.findFirstOrThrow({ where: f.scope })
          const probeId = finding!.probes[0].id
          await f.client.journeyDesignQuestion.updateMany({ where: f.scope, data: { open: false } })
          for (const action of ['activate', 'navigate']) {
            const run = { ...f.scope, discoveryRevisionId: design.discoveryRevisionId!, runId: 'interrupted-' + action }
            const event = { probeId, action, step: 1 }
            await f.client.journeyDesign.update({
              where: { journeyId: f.scope.journeyId },
              data: { status: 'UNKNOWN', runId: run.runId, pendingOperation: hashCanonical({ run, event }) },
            })
            await checkpoint(f.client, run, action, 'RESERVED', event)
            await checkpoint(f.client, run, 'inspection', 'UNKNOWN')
            if (action === 'activate') {
              expect(await automaticDesignVersion(f.scope, f.client)).toBeUndefined()
              expect(await readAppManagedJourneyContinuation(f.input, f.client)).toBeNull()
              expect(await read()).toMatchObject({ status: 'UNKNOWN', retryInspection: false })
              await expect(
                saveJourneyDesigner(
                  { ...f.input, version: finding!.version, command: { type: 'retryInspection' } },
                  f.client,
                ),
              ).rejects.toThrow()
            } else {
              expect(await read()).toMatchObject({ status: 'ATTENTION', interruptedPage: '/', automatic: true })
              expect(await readAppManagedJourneyContinuation(f.input, f.client)).toMatchObject({
                role: 'DESIGN_INSPECTION',
                version: finding!.version,
              })
            }
          }
          expect(hits).toEqual(['GET /'])
        }
        await saveJourneyDesigner(
          {
            ...f.input,
            version: finding!.version,
            command: { type: control === 'Featured' ? 'automatic' : 'retryInspection' },
          },
          f.client,
        )
      }
      const result = await read()
      expect(result?.status, JSON.stringify(result?.issues)).toBe('READY')
      expect(result?.issues).toEqual([])
      expect(hits).toEqual(
        Array(control === 'Recent' ? 4 : control === 'Featured' ? 3 : exerciseRetry ? 2 : 1).fill('GET /'),
      )
      if (control === 'Featured' || control === 'Recent') {
        const events = await f.client.journeyDesignCheckpoint.findMany({
          where: { ...f.scope, operation: 'navigate', status: 'INTERRUPTED' },
        })
        expect(events).toHaveLength(control === 'Featured' ? 1 : 3)
        expect(await readAppManagedJourneyContinuation(f.input, f.client)).toMatchObject({ role: 'SCOUT' })
      }
    } finally {
      server.close()
    }
  },
  30000,
)
