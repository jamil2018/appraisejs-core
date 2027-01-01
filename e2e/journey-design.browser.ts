import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { appendFile, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createServer, type RequestListener } from 'node:http'
import { createServer as createHttpsServer } from 'node:https'
import type { AddressInfo } from 'node:net'
import { expect, test, type Page } from '@playwright/test'
import prisma from '../src/config/db-config'
import { hashQualityJourneyExecutionValue } from '../src/lib/quality-journey'
import { designPinSchema } from '../src/lib/quality-journey/designer-pin'
import { createTargetProjectFixture } from '../src/test/migrated-test-database'
import { openSourceExport } from './helpers/source-export'

const blog = '00000000-0000-4000-8000-000000000111'
const shop = '00000000-0000-4000-8000-000000000222'

const httpsJourney = process.env.APPRAISE_E2E_NATIVE_HTTPS_JOURNEY === '1'
const directHttpsJourney = process.env.APPRAISE_E2E_NATIVE_DIRECT_HTTPS_JOURNEY === '1'
const directSessionJourney = process.env.APPRAISE_E2E_NATIVE_DIRECT_SESSION_JOURNEY === '1'
const tlsTrustHash = directHttpsJourney
  ? process.env.APPRAISE_E2E_NATIVE_DIRECT_HTTPS_TRUST_HASH
  : process.env.APPRAISE_NATIVE_HTTPS_TRUST_HASH
async function ownedJourneyServer(port: number, handler: RequestListener) {
  if (!httpsJourney || port !== 43218) return createServer(handler)
  const dir = directHttpsJourney
    ? process.env.APPRAISE_E2E_NATIVE_HTTPS_FIXTURE_DIR
    : process.env.APPRAISE_NATIVE_HTTPS_DIRECTORY
  if (!dir) throw Error('Owned fixture TLS directory unavailable')
  return createHttpsServer(
    { key: await readFile(join(dir, 'private-key.pem')), cert: await readFile(join(dir, 'certificate.pem')) },
    handler,
  )
}
const nativeJourneyOrigin = (port: number) => (httpsJourney && port === 43218 ? 'https' : 'http') + '://127.0.0.1:'
async function product(inventoryOnly = false, port = 0) {
  let changed = false
  let exploreHeading = 'Explore'
  let stock = '<button>Show stock</button>'
  const counts = { explore: 0, detail: 0, inventory: 0, denied: 0, sessionProof: 0 }
  // Discovery/design are intentionally passive and cannot establish a session.
  // Arm the extra synthetic session resource only after exact native source and permission review.
  let sessionFixture = false
  const sessions = new Set<string>()
  const server = await ownedJourneyServer(port, (req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.setHeader('Cache-Control', 'no-store')
    if (req.method === 'GET') {
      if (sessionFixture && req.url === '/session-proof') {
        const token = /visitor=([A-Za-z0-9_-]+)/.exec(req.headers.cookie ?? '')?.[1] ?? ''
        // Discovery is deliberately anonymous and must still observe the public
        // heading. The native session run must additionally prove an authenticated
        // resource hit (below and through the independent worker receipt).
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8')
        if (!sessions.has(token)) return res.end('/* anonymous discovery */')
        counts.sessionProof++
        return res.end("document.documentElement.dataset.sessionProof='present'")
      }
      if (inventoryOnly && req.url === '/inventory') {
        counts.inventory++
        return res.end('<title>Warehouse</title><main>' + stock + '</main>')
      }
      if (!inventoryOnly && req.url === '/posts/apricot') {
        counts.detail++
        return res.end('<title>Apricot Jam</title><main><h1>Apricot Jam</h1></main>')
      }
      if (!inventoryOnly && req.url === '/explore') {
        counts.explore++
        if (sessionFixture && !sessions.has(/visitor=([A-Za-z0-9_-]+)/.exec(req.headers.cookie ?? '')?.[1] ?? '')) {
          const token = randomUUID()
          sessions.add(token)
          res.setHeader('Set-Cookie', 'visitor=' + token + '; Secure; HttpOnly; Path=/; SameSite=Strict')
        }
        return res.end(`<!DOCTYPE html><title>Blogen</title>
        ${changed ? '' : '<header><input type="search" aria-label="Search posts"></header>'}
        <main><h1>${exploreHeading}</h1><form action="/explore">
          <input type="search" aria-label="Find a post" name="q"><button>Search</button>
        </form><section></section></main>
        ${sessionFixture ? '<script src="/session-proof"></script>' : ''}
        <script>
          document.forms[0].onsubmit = event => {
            event.preventDefault()
            const query = event.target.q.value.trim()
            document.querySelector('section').innerHTML = !query ? '<h2>All posts</h2>'
              : query === 'Apricot' ? '<a href="/posts/apricot">Apricot Jam</a>' : '<h2>No posts found</h2>'
          }
        </script>`)
      }
      if (req.url === '/favicon.ico') return res.writeHead(204).end()
    }
    counts.denied++
    res.writeHead(403).end()
  })
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  return {
    origin: nativeJourneyOrigin(port) + (server.address() as AddressInfo).port,
    counts,
    armSession: () => {
      if (!directSessionJourney || port !== 43218) throw Error('Unexpected session fixture admission')
      sessionFixture = true
    },
    changeInventory: () => {
      stock = '<section><button>Show stock</button></section>'
    },
    setExploreHeading: (value: string) => {
      exploreHeading = value
    },
    removeHeader: () => {
      changed = true
    },
    restoreHeader: () => {
      changed = false
    },
    close: () => server.close(),
  }
}

async function project(id: string, canonicalPath = join(tmpdir(), id)) {
  await createTargetProjectFixture(prisma, {
    id,
    kind: 'LOCAL_WORKSPACE',
    canonicalIdentity: 'design-fixture:' + id,
    canonicalPath,
    displayName: 'Disposable Journey fixture',
    fingerprint: hashQualityJourneyExecutionValue(id),
  })
}

/** Starts a Journey from a new chat, the way a person would. */
async function startFromChat(page: Page, baseURL: string, id: string, title: string, objective: string) {
  await page.context().addCookies([{ name: 'appraise-active-project', value: id, url: baseURL }])
  await page.goto('/conversations/new?project=' + id)
  const composer = page.getByRole('textbox', { name: 'Message the assistant' })
  await composer.fill(title)
  await composer.press('Enter')
  const brief = page.getByRole('textbox', { name: 'What do you want to validate?' })
  await brief.fill(objective)
  await expect(page.getByText(/Appraise explores up to three/)).toHaveCount(0)
  await expect(page.getByRole('checkbox', { name: /Explore the app before/ })).toHaveCount(0)
  await page.getByRole('button', { name: 'Start journey', exact: true }).click()
  await expect(page).toHaveURL(/\/quality-journeys\/qjy_[^/?]+\?project=/)
  return new URL(page.url()).pathname.split('/').at(-1)!
}

async function start(page: Page, baseURL: string, id: string, objective: string, search = id === blog) {
  const title = id === shop ? 'Test inventory' : search ? 'Test Blogen search' : 'Test Explore route'
  const journeyId = await startFromChat(page, baseURL, id, title, objective)
  if (search) await page.getByRole('button', { name: /All posts, recommended/ }).click()
  // Preserve coverage of existing, explicitly granted interactive Journeys.
  // New checks are passive and cannot grant search or submission authority.
  if (search) await prisma.journeyDesign.update({ where: { journeyId }, data: { status: 'PAUSED' } })
  await page.getByRole('button', { name: 'Approve criteria' }).click()
  return journeyId
}

async function metrics(journeyId: string, start: number, counts: Record<string, number>) {
  const providerCalls = await prisma.qualityJourneyWorkAttempt.count({
    where: { workItem: { journeyId }, dispatchAdapterId: { not: null } },
  })
  const requirementQuestions = await prisma.qualityJourneyAnalysisQuestion.count({ where: { journeyId } })
  const journey = await prisma.qualityJourney.findUniqueOrThrow({ where: { id: journeyId } })
  const checkpoints = await prisma.journeyDesignCheckpoint.findMany({
    where: { journeyId },
    select: { operation: true, status: true },
  })
  const cacheHits = checkpoints.filter(c => c.operation === 'get_cached_page' && c.status === 'HIT').length
  const candidates = checkpoints.filter(
    c => c.operation === 'lookup_product_knowledge' && c.status === 'CANDIDATE',
  ).length
  const designQuestions = await prisma.journeyDesignQuestion.count({ where: { journeyId } })
  const result = {
    chatThroughReviewMs: Date.now() - start,
    journeyThroughReviewMs: Date.now() - journey.createdAt.getTime(),
    providerCalls,
    requirementQuestions,
    designQuestions,
    cacheHits,
    candidates,
    ...counts,
  }
  console.log('Controlled review metrics', result)
  expect(result.providerCalls).toBeGreaterThan(0)
}

test('a fresh project uses verified design without a project switch', async ({ page, baseURL }) => {
  test.setTimeout(240_000)
  const site = await product()
  try {
    const id = randomUUID()
    await project(id)
    await prisma.environment.create({ data: { targetProjectId: id, baseUrl: site.origin, name: 'Public' } })
    const started = Date.now()
    const journeyId = await start(page, baseURL!, id, 'Check the public Explore heading at ' + site.origin + '/explore')
    await expect(page.getByRole('form', { name: 'Design scope' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Approve pending scenarios' })).toBeVisible()
    await verifyFresh(journeyId, id, 1)
    await metrics(journeyId, started, site.counts)
  } finally {
    site.close()
  }
})

if (process.env.APPRAISE_E2E_NATIVE_JOURNEY_RUNTIME === '1') {
  for (const engine of ['PLAYWRIGHT', 'SELENIUM'] as const) {
    const label = engine === 'PLAYWRIGHT' ? 'Playwright' : 'Selenium'
    test(
      'read-only approved Journey runs exact native ' +
        label +
        ' source through consumed permission and native evidence',
      async ({ page, baseURL }) => {
        test.setTimeout(360000)
        const site = await product(false, 43218)
        const rerunNative = process.env.APPRAISE_E2E_NATIVE_HISTORICAL_RERUN === '1'
        const typedNative = process.env.APPRAISE_E2E_NATIVE_TYPED_PERMISSION === '1'
        const id = randomUUID()
        const workspace = await mkdtemp(join(tmpdir(), 'native-journey-project-'))
        try {
          await project(id, workspace)
          const environment = await prisma.environment.create({
            data: { targetProjectId: id, baseUrl: site.origin, name: 'Public' },
          })
          if (typedNative) {
            await page.context().addCookies([{ name: 'appraise-active-project', value: id, url: baseURL! }])
            await page.goto('/settings/project?project=' + id)
            await page.getByRole('button', { name: 'Choose native engine' }).click()
            const dialog = page.getByRole('dialog')
            await dialog.getByLabel('Automation engine').selectOption(engine)
            await dialog.getByRole('button', { name: 'Set selected engine' }).click()
            await expect(page.getByText(/Changing engines requires a reviewed migration/)).toBeVisible()
            const defaults = page.getByRole('form', { name: 'Defaults for Disposable Journey fixture' })
            await defaults.getByText('Project environments', { exact: true }).click()
            await defaults.getByLabel('Journey exploration').selectOption(environment.id)
            await defaults.getByLabel('Journey execution').selectOption(environment.id)
            await defaults.getByRole('button', { name: 'Save project defaults' }).click()
            await expect(defaults.getByRole('status')).toHaveText('Defaults saved.')
            expect((await prisma.targetProject.findUniqueOrThrow({ where: { id } })).automationFramework).toBe(engine)
            expect(await prisma.testRun.count({ where: { targetProjectId: id } })).toBe(0)
          } else await prisma.targetProject.update({ where: { id }, data: { automationFramework: engine } })
          const journeyId = await start(
            page,
            baseURL!,
            id,
            'Check the public Explore heading at ' + site.origin + '/explore',
          )
          const where = { journeyId, targetProjectId: id }
          await expect(page.getByRole('button', { name: 'Approve pending scenarios' })).toBeVisible()
          await verifyFresh(journeyId, id, 1)
          expect(await prisma.testCase.count({ where: { targetProjectId: id } })).toBe(0)
          await page.getByRole('button', { name: 'Approve pending scenarios' }).click()
          await expect(page.getByText('Inspect prepared actions', { exact: true })).toBeVisible()
          if (typedNative) await inspectGeneratedWorkspace(page, journeyId, id, 1)
          const panel = await openSourceExport(page)
          await panel.getByRole('button', { name: 'Prepare and review native source' }).click()
          await expect(panel.getByRole('link', { name: 'Download exact retained source' })).toBeVisible()
          const native = await prisma.engineNativeJourneyBinding.findFirstOrThrow({ where })
          if (typedNative) {
            const stored = await prisma.engineNativeArtifact.findUniqueOrThrow({
              where: { targetProjectId_artifactHash: { targetProjectId: id, artifactHash: native.artifactHash } },
            })
            const files = JSON.parse(stored.artifactJson).files as Array<{ path: string; source: string }>
            expect(stored.engine).toBe(engine.toLowerCase())
            const reviewed = files.find(f => f.path.startsWith('tests/'))!
            expect(await panel.getByLabel('Prepared native source code').textContent()).toBe(reviewed.source)
            const href = await panel.getByRole('link', { name: 'Download exact retained source' }).getAttribute('href')
            const response = await page.request.get(href!)
            expect(response.status()).toBe(200)
            expect(response.headers()['x-appraise-artifact-hash']).toBe(native.artifactHash)
            const archive = join(workspace, 'reviewed.zip')
            await writeFile(archive, await response.body())
            const unpack = promisify(execFile)
            const inventory = await unpack('unzip', ['-Z1', archive])
            expect(inventory.stdout.trim().split('\n').sort()).toEqual(files.map(file => file.path).sort())
            for (const file of files) {
              const { stdout } = await unpack('unzip', ['-p', archive, file.path], { encoding: 'buffer' })
              expect(stdout.equals(Buffer.from(file.source)), file.path).toBe(true)
            }
            expect(await prisma.engineNativeArtifact.findMany({ where: { targetProjectId: id } })).toEqual([stored])
            expect(await prisma.testRun.count({ where: { targetProjectId: id } })).toBe(0)
          }
          if (process.env.APPRAISE_E2E_NATIVE_PROJECT_FOLDER === '1') {
            const stored = await prisma.engineNativeArtifact.findUniqueOrThrow({
              where: { targetProjectId_artifactHash: { targetProjectId: id, artifactHash: native.artifactHash } },
            })
            const files = JSON.parse(stored.artifactJson).files as Array<{ path: string; source: string }>
            const dir = join(
              workspace,
              'appraise-tests',
              'native-' + engine.toLowerCase() + '-' + native.artifactHash.slice(7),
            )
            await expect(stat(dir)).rejects.toMatchObject({ code: 'ENOENT' })
            await panel.getByText('Export native source to project', { exact: true }).click()
            const preview = panel.getByRole('button', { name: 'Preview native project files' })
            await preview.click()
            await panel.getByRole('button', { name: 'Create exact source package' }).click()
            await expect(panel.getByRole('status').filter({ hasText: /Added · appraise-tests/ })).toBeVisible()
            for (const file of files) expect(await readFile(join(dir, file.path))).toEqual(Buffer.from(file.source))
            const receipt = await prisma.journeyProjectExport.findFirstOrThrow({ where: { ...where, phase: 'RESULT' } })
            expect(JSON.parse(receipt.evidenceJson)).toMatchObject({ result: 'Added', after: stored.executableHash })
            await preview.click()
            await panel.getByRole('button', { name: 'Record unchanged package' }).click()
            await expect(panel.getByRole('status').filter({ hasText: /Unchanged · appraise-tests/ })).toBeVisible()
            // Normal standalone native CLI: no Appraise compilation or provider.
            const runNative = promisify(execFile)
            await runNative('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], {
              cwd: dir,
              timeout: 90000,
            })
            await expect(
              runNative('npm', ['test'], {
                cwd: dir,
                timeout: 90000,
                env: {
                  ...process.env,
                  APPRAISE_BASE_URL: site.origin,
                  APPRAISE_NATIVE_POLICY: '',
                  APPRAISE_NATIVE_LIFECYCLE_SOCKET: '',
                },
              }),
            ).resolves.toMatchObject({ stdout: expect.any(String) })
            for (const file of files) expect(await readFile(join(dir, file.path))).toEqual(Buffer.from(file.source))
            // This isolated fixture owns these generated runtime outputs.
            await rm(join(dir, 'node_modules'), { recursive: true, force: true })
            await rm(join(dir, 'test-results'), { recursive: true, force: true })
            const changed = join(dir, files.find(f => f.path.startsWith('tests/'))!.path)
            await appendFile(changed, '\n// local human edit, never restored or used in managed execution')
            await preview.click()
            await expect(panel.getByRole('alert').filter({ hasText: /never overwritten/ })).toBeVisible()
            expect(await readFile(changed, 'utf8')).toContain('local human edit')
            expect(await prisma.journeyProjectExport.count({ where })).toBe(4)
            expect(await prisma.engineNativeArtifact.count({ where: { targetProjectId: id } })).toBe(1)
          }
          expect(await prisma.qualityJourneyExecutionConsent.count({ where })).toBe(0)
          expect(await prisma.qualityJourneyExecutionCycle.count({ where })).toBe(0)
          if (typedNative) {
            const conversation = await prisma.projectConversation.findFirstOrThrow({
              where: { targetProjectId: id },
              orderBy: { createdAt: 'desc' },
            })
            await page.goto(
              '/conversations/' + conversation.id + '?project=' + id + '&kind=quality-journey&record=' + journeyId,
            )
            const composer = page.getByRole('textbox', { name: 'Message the assistant' })
            const hitsBeforeReview = site.counts.explore
            await composer.fill('Allow and run these tests')
            await composer.press('Enter')
            await expect(page.getByText(/Review the current Run permission card before allowing tests/)).toBeVisible()
            expect(await prisma.qualityJourneyExecutionConsent.count({ where })).toBe(0)
            expect(await prisma.qualityJourneyExecutionCycle.count({ where })).toBe(0)
            expect(site.counts.explore).toBe(hitsBeforeReview)
          }
          const review = typedNative
            ? page.locator('form#journey-run-request').getByRole('button', { name: 'Review run permission' })
            : page.getByRole('button', { name: 'Review run permission' })
          await review.click()
          const allow = page.getByRole('button', { name: 'Allow and run these tests' })
          await expect(allow).toBeEnabled()
          const scope = page.getByRole('region', { name: 'Reviewed run scope' })
          await scope.getByText('Details', { exact: true }).click()
          await expect(scope).toContainText(native.artifactHash)
          const consent = await prisma.qualityJourneyExecutionConsent.findFirstOrThrow({ where })
          expect(consent.status).toBe('REQUESTED')
          expect(JSON.parse(consent.scopeJson).nativeSourceHashes).toEqual({
            [native.preparedCapsuleId]: native.artifactHash,
          })
          const beforeNativeHits = site.counts.explore
          const beforeNativeSessionProof = site.counts.sessionProof
          if (directSessionJourney) {
            expect(beforeNativeSessionProof).toBe(0)
            site.armSession()
          }
          if (rerunNative) site.setExploreHeading('Temporarily unavailable')
          if (typedNative) {
            const composer = page.getByRole('textbox', { name: 'Message the assistant' })
            await composer.fill('Allow and run these tests')
            await composer.press('Enter')
            await expect(page.getByText(/Run permission recorded\. Check the saved Journey activity/)).toBeVisible({
              timeout: 60000,
            })
          } else await allow.click()
          await expect
            .poll(
              async () => {
                const active = await prisma.qualityJourneyExecutionCycle.findFirst({
                  where,
                  include: { testRuns: true },
                })
                return active?.status === 'COMPLETED' || active?.testRuns.some(r => r.status === 'OWNERSHIP_LOST')
              },
              { timeout: 180000 },
            )
            .toBe(true)
          expect((await prisma.qualityJourneyExecutionCycle.findFirstOrThrow({ where })).status).toBe('COMPLETED')
          const cycle = await prisma.qualityJourneyExecutionCycle.findFirstOrThrow({
            where,
            include: {
              testRuns: { include: { testRun: { include: { engineNativeQualification: true, reports: true } } } },
              evidenceReceipts: true,
            },
          })
          expect(cycle.testRuns).toHaveLength(1)
          const run = cycle.testRuns[0].testRun
          if (process.env.APPRAISE_E2E_NATIVE_ADMISSION_REFUSAL === '1') {
            expect(run).toMatchObject({
              status: 'COMPLETED',
              result: 'BLOCKED',
              evidenceHealth: 'infrastructure_failure',
              intent: 'QUALITY_JOURNEY',
            })
            expect(run.engineNativeQualification).toMatchObject({
              artifactHash: native.artifactHash,
              status: 'ERROR',
              journeyExecutionCycleId: cycle.id,
              errorMessage: 'Native Journey admission refused before runner launch.',
              ownedProcessGroupId: null,
              closureJson: null,
              reportText: null,
              receiptHash: null,
            })
            expect(run.reports).toHaveLength(0)
            expect(await prisma.testRunTestCase.findFirstOrThrow({ where: { testRunId: run.id } })).toMatchObject({
              status: 'COMPLETED',
              result: 'UNTESTED',
            })
            expect(cycle.evidenceReceipts).toHaveLength(1)
            expect(JSON.parse(cycle.evidenceReceipts[0].evidenceJson)).toMatchObject({
              result: 'BLOCKED',
              evidenceHealth: 'infrastructure_failure',
              missingArtifacts: ['report'],
            })
            if (httpsJourney) expect(run.engineNativeQualification?.tlsTrustHash).toBe(tlsTrustHash)
            expect(await prisma.runtimeCapsule.count({ where: { testRunId: run.id } })).toBe(0)
            expect(
              (await prisma.qualityJourneyExecutionConsent.findUniqueOrThrow({ where: { id: consent.id } })).status,
            ).toBe('CONSUMED')
            expect(site.counts.explore).toBe(beforeNativeHits)
            expect(site.counts.denied).toBe(0)
            return
          }
          expect(run).toMatchObject({
            status: 'COMPLETED',
            result: rerunNative ? 'FAILED' : 'PASSED',
            evidenceHealth: 'valid',
            intent: 'QUALITY_JOURNEY',
          })
          expect(run.engineNativeQualification).toMatchObject({
            engine: engine.toLowerCase(),
            policyScope: directSessionJourney
              ? 'https-direct-session-authorized-read-v1'
              : directHttpsJourney
                ? 'https-direct-authorized-read-v1'
                : httpsJourney
                  ? engine === 'PLAYWRIGHT'
                    ? 'https-loopback-origin-method-v1'
                    : 'https-loopback-get-head-v1'
                  : engine === 'PLAYWRIGHT'
                    ? 'http-loopback-origin-method-v1'
                    : 'http-loopback-get-head-v1',
            artifactHash: native.artifactHash,
            status: 'COMPLETED',
            journeyExecutionCycleId: cycle.id,
          })
          expect(JSON.parse(run.engineNativeQualification!.closureJson!).runtimeBrowserCleanup).toBe(
            'CLOSE_ACKNOWLEDGED',
          )
          expect(run.reports).toHaveLength(1)
          expect(cycle.evidenceReceipts).toHaveLength(1)
          expect(JSON.parse(cycle.evidenceReceipts[0].evidenceJson)).toMatchObject({
            nativeArtifactHash: native.artifactHash,
            nativeReceiptHash: run.engineNativeQualification!.receiptHash,
            result: rerunNative ? 'FAILED' : 'PASSED',
            evidenceHealth: 'valid',
          })
          if (httpsJourney) expect(run.engineNativeQualification?.tlsTrustHash).toBe(tlsTrustHash)
          if (directSessionJourney) {
            expect(site.counts.sessionProof).toBeGreaterThan(beforeNativeSessionProof)
            expect(run.engineNativeQualification?.reportText).toContain('ephemeral-exact-origin-cookie-v1')
          }
          expect(await prisma.runtimeCapsule.count({ where: { testRunId: run.id } })).toBe(0)
          expect(
            (await prisma.qualityJourneyExecutionConsent.findUniqueOrThrow({ where: { id: consent.id } })).status,
          ).toBe('CONSUMED')
          expect(site.counts.denied).toBe(0)
          if (typedNative) {
            expect(site.counts.explore).toBe(beforeNativeHits + 1)
            expect(await prisma.qualityJourneyExecutionConsent.count({ where })).toBe(1)
            expect(await prisma.qualityJourneyExecutionCycle.count({ where })).toBe(1)
            const detail = await page.context().newPage()
            try {
              const receipt = run.engineNativeQualification!
              await detail.goto(
                '/test-cases/' + receipt.caseId + '?project=' + id + '&capsule=' + native.preparedCapsuleId,
              )
              const source = detail.getByRole('link', {
                name: 'View verified ' + receipt.engine + ' source · ' + native.artifactHash,
              })
              await expect(source).toHaveAttribute('href', '/test-runs/' + run.id + '?project=' + id + '#native-source')
              await source.click()
              const artifact = await prisma.engineNativeArtifact.findUniqueOrThrow({
                where: { targetProjectId_artifactHash: { targetProjectId: id, artifactHash: native.artifactHash } },
              })
              await expect(detail.getByRole('region', { name: 'Native source' })).toContainText(artifact.executableHash)
              await detail.goto('/reports/' + run.reports[0].id + '?project=' + id)
              await expect(detail.getByRole('main')).toContainText('Explore')
            } finally {
              await detail.close()
            }
            await page.reload()
            await expect(page.getByRole('region', { name: 'Runs' }).getByRole('link')).toHaveAttribute(
              'href',
              '/test-runs/' + run.id + '?project=' + id,
            )
            await expect(page.getByText(/Run permission recorded\. Check the saved Journey activity/)).toHaveCount(1)
            expect(site.counts.explore).toBe(beforeNativeHits + 1)
          }
          if (rerunNative) {
            const { readHistoricalRerun } = await import('../src/services/test-run/historical-rerun-service')
            await expect
              .poll(() => readHistoricalRerun({ testRunId: run.id, targetProjectId: id }, prisma), { timeout: 60000 })
              .toMatchObject({
                status: 'ready',
                nativeTarget: engine.toLowerCase(),
                receiptId: cycle.evidenceReceipts[0].id,
              })
            const { readReportJourneyAssertion } = await import('../src/services/report/journey-assertion-lineage')
            const failed = await prisma.reportStep.findFirstOrThrow({
              where: { status: 'FAILED', reportScenario: { reportFeature: { reportId: run.reports[0].id } } },
            })
            const selectedFailure = { reportId: run.reports[0].id, reportStepId: failed.id, targetProjectId: id }
            await expect(readReportJourneyAssertion(selectedFailure, prisma)).resolves.toMatchObject({
              testRunId: run.id,
              attemptId: run.engineNativeQualification!.id,
              evidenceReceiptId: cycle.evidenceReceipts[0].id,
            })
            await prisma.reportStep.update({ where: { id: failed.id }, data: { matchLocation: 'native:tampered' } })
            await expect(readReportJourneyAssertion(selectedFailure, prisma)).resolves.toBeNull()
            await prisma.reportStep.update({ where: { id: failed.id }, data: { matchLocation: failed.matchLocation } })
            const originalReceipt = run.engineNativeQualification!.receiptHash
            site.setExploreHeading('Explore')
            await page.goto('/conversations/new?project=' + id)
            const composer = page.getByRole('textbox', { name: 'Message the assistant' })
            const messages = page.getByRole('list', { name: 'Messages' })
            const say = async (text: string) => {
              const replies = messages.locator('li[data-role="APPRAISE"]')
              const count = await replies.count()
              await composer.fill(text)
              await composer.press('Enter')
              await expect(replies).toHaveCount(count + 1)
            }
            await say('Show recent failed runs')
            await say('Rerun that check')
            const again = messages.getByRole('button', { name: 'Allow and rerun' })
            await expect(again).toBeVisible({ timeout: 60000 })
            expect(await prisma.testRun.count({ where: { targetProjectId: id } })).toBe(1)
            await again.click()
            await expect
              .poll(
                async () => {
                  const successor = await prisma.testRun.findFirst({
                    where: { targetProjectId: id, id: { not: run.id } },
                  })
                  return successor?.result
                },
                { timeout: 180000 },
              )
              .toBe('PASSED')
            const all = await prisma.testRun.findMany({
              where: { targetProjectId: id },
              include: { engineNativeQualification: true, reports: true },
            })
            expect(all).toHaveLength(2)
            const prior = all.find(r => r.id === run.id)!
            const successor = all.find(r => r.id !== run.id)!
            expect(prior.result).toBe('FAILED')
            expect(prior.engineNativeQualification?.receiptHash).toBe(originalReceipt)
            expect(successor.engineNativeQualification?.artifactHash).toBe(native.artifactHash)
            expect(successor.engineNativeQualification?.receiptHash).not.toBe(originalReceipt)
            expect(successor.reports).toHaveLength(1)
            expect(await prisma.runtimeCapsule.count({ where: { targetProjectId: id } })).toBe(0)
            expect(await prisma.engineNativeArtifact.count({ where: { targetProjectId: id } })).toBe(1)
            expect(await prisma.qualityJourneyExecutionConsent.count({ where: { ...where, status: 'CONSUMED' } })).toBe(
              2,
            )
          }
          await page.goto('/reports/' + run.reports[0].id + '?project=' + id)
          await expect(page.getByText(/Explore/).first()).toBeVisible()
        } catch (error) {
          // This test owns the database and controlled provider; report only its synthetic
          // stage, assignment statuses and visible blocking message, never provider credentials.
          const records = await prisma.qualityJourney.findMany({
            where: { targetProjectId: id },
            select: { id: true, stage: true, status: true },
          })
          const work = await prisma.qualityJourneyWorkItem.findMany({
            where: { targetProjectId: id },
            select: { role: true, status: true, attempts: { select: { status: true, failureJson: true } } },
          })
          const runs = await prisma.qualityJourneyExecutionCycle.findMany({
            where: { targetProjectId: id },
            select: {
              status: true,
              testRuns: {
                select: {
                  status: true,
                  testRun: {
                    select: {
                      status: true,
                      result: true,
                      engineNativeQualification: { select: { status: true, errorMessage: true } },
                    },
                  },
                },
              },
            },
          })
          console.log(
            'Controlled native Journey failure',
            JSON.stringify({
              records,
              work,
              runs,
              counts: site.counts,
              view: (
                await page
                  .locator('body')
                  .innerText()
                  .catch(() => '')
              ).slice(-3500),
            }).slice(0, 7000),
          )
          throw error
        } finally {
          site.close()
          await rm(workspace, { recursive: true, force: true })
        }
      },
    )
  }
}

async function restoreApprovedSearch(page: Page, journeyId: string, targetProjectId = blog) {
  const { saveJourneyDesigner } = await import('../src/services/coordinator/journey-design-service')
  await expect
    .poll(async () => (await prisma.qualityJourney.findUniqueOrThrow({ where: { id: journeyId } })).stage)
    .toBe('DISCOVERY')
  const journey = await prisma.qualityJourney.findUniqueOrThrow({ where: { id: journeyId } })
  const environment = await prisma.environment.findFirstOrThrow({ where: { targetProjectId } })
  await saveJourneyDesigner({
    journeyId,
    targetProjectId,
    expectedStateHash: journey.stateHash,
    version: 0,
    command: {
      type: 'authorize',
      environmentId: environment.id,
      allowSearch: true,
      loadResources: true,
      probes: [
        {
          id: 'header',
          kind: 'fill',
          region: 'header',
          route: '/explore',
          query: 'Plum',
          fieldName: 'Search posts',
          criterionIndices: [0],
          requirementIds: ['header'],
        },
        {
          id: 'known',
          kind: 'detail',
          region: 'main',
          route: '/explore',
          query: 'Apricot',
          expected: 'Apricot Jam',
          detailRoute: '/posts/apricot',
          fieldName: 'Find a post',
          criterionIndices: [1],
          requirementIds: ['detail'],
        },
        {
          id: 'empty',
          kind: 'empty',
          region: 'main',
          route: '/explore',
          query: 'Kumquat',
          expected: 'No posts found',
          fieldName: 'Find a post',
          criterionIndices: [2],
          requirementIds: ['empty'],
        },
        {
          id: 'blank',
          kind: 'blank',
          region: 'main',
          route: '/explore',
          expected: 'All posts',
          fieldName: 'Find a post',
          criterionIndices: [3],
          requirementIds: ['blank'],
        },
      ],
    },
  })
  await page.reload()
}

async function verifyFresh(journeyId: string, targetProjectId: string, n: number) {
  const where = { journeyId, targetProjectId }
  const verifications = await prisma.journeyVerification.findMany({ where })
  expect(verifications).toHaveLength(n)
  for (const check of verifications) {
    expect(check.status).toBe('VERIFIED')
    expect(check.claimRevisionId).toBeTruthy()
    const ids: string[] = JSON.parse(check.observationIdsJson)
    expect(ids.length).toBeGreaterThan(0)
    expect(
      await prisma.journeyObservation.count({
        where: { ...where, runId: check.runId, scopeHash: check.scopeHash, id: { in: ids } },
      }),
    ).toBe(ids.length)
  }
  expect(await prisma.journeyDesignQuestion.count({ where })).toBe(0)
  const portfolios = await prisma.qualityJourneyScenarioPortfolioRevision.findMany({
    where,
    include: { scenarios: true },
  })
  expect(portfolios).toHaveLength(1)
  expect(portfolios[0].scenarios).toHaveLength(n)
  for (const row of portfolios[0].scenarios) {
    const { steps } = JSON.parse(row.behavioralIntentJson)
    expect(steps.length).toBeGreaterThanOrEqual(2)
    expect(row.behavioralIntentJson).not.toMatch(/placeholder|\bTBD\b|\bTODO\b|locator ID|sha256:/i)
  }
  expect(await prisma.qualityJourneyAnalysisDecision.count({ where: { journeyId } })).toBe(1)
  expect(await prisma.qualityJourneyExecutionConsent.count({ where: { journeyId } })).toBe(0)
  return verifications.map(check => check.claimRevisionId).sort()
}

// Runs a program the way someone outside Appraise would, without this process's module settings.
function runOutside(file: string, args: string[], cwd: string, env: Record<string, string> = {}) {
  return new Promise<{ code: number; output: string }>(done =>
    execFile(
      file,
      args,
      { cwd, timeout: 180_000, env: { ...process.env, NODE_PATH: '', NODE_OPTIONS: '', ...env } },
      (error, stdout) => done({ code: error ? Number(error.code ?? 1) : 0, output: stdout }),
    ),
  )
}

type CucumberFeature = {
  elements: {
    tags: { name: string }[]
    steps: { result: { status: string }; embeddings?: { mime_type: string }[] }[]
  }[]
}

async function exportedResults(directory: string, origin: string) {
  const { code, output } = await runOutside(
    process.execPath,
    ['node_modules/@playwright/test/cli.js', 'test', '--config=playwright.config.cjs'],
    directory,
    { APPRAISE_BASE_URL: origin },
  )
  const report = JSON.parse(await readFile(join(directory, 'test-results/report.json'), 'utf8'))
  const features: CucumberFeature[] = JSON.parse(
    await readFile(join(directory, 'test-results/cucumber-report.json'), 'utf8'),
  )
  const failedSteps = features.flatMap(({ elements }) =>
    elements.flatMap(({ tags, steps }) =>
      steps
        .filter(step => step.result.status === 'failed')
        .map(step => ({ tags: tags.map(tag => tag.name), image: step.embeddings?.[0].mime_type })),
    ),
  )
  return { code, output, failedSteps, stats: report.stats as { expected: number; unexpected: number } }
}

test('an approved search Journey exports tests that run without Appraise and catch a missing header', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(420_000)
  const site = await product()
  const workspace = await mkdtemp(join(tmpdir(), 'journey-export-'))
  const id = randomUUID()
  try {
    await project(id, workspace)
    await prisma.environment.create({ data: { targetProjectId: id, baseUrl: site.origin, name: 'Public' } })
    const objective =
      'Test Blogen search at ' +
      site.origin +
      '/explore anonymously. Allow read-only header probe Plum, finding Apricot Jam by Apricot, opening /posts/apricot, checking Kumquat for No posts found and a blank query.'
    // A first test made from a web address, before any Journey, is exported beside the approved ones.
    await page.goto('/dashboard?project=' + id)
    await page.getByRole('textbox', { name: 'Web address' }).fill(site.origin + '/explore')
    await page.getByRole('button', { name: 'Create and run test' }).click()
    await expect(page.getByRole('heading', { name: 'Run passed' })).toBeVisible({ timeout: 60_000 })
    const journeyId = await start(page, baseURL!, id, objective, true)
    await restoreApprovedSearch(page, journeyId, id)
    await prepare(page, journeyId, 4)

    const panel = await openSourceExport(page)
    for (const framework of ['playwright', 'selenium']) {
      await panel.getByRole('combobox', { name: 'Export framework' }).selectOption(framework)
      await panel.getByRole('button', { name: 'Preview prepared source' }).click()
      await expect(panel.getByLabel('Prepared native source code')).toContainText(framework)
    }

    const directory = await downloadTests(page, id, workspace)
    expect(await exportedResults(directory, site.origin)).toMatchObject({
      code: 0,
      stats: { expected: 5, unexpected: 0 },
    })
    site.removeHeader()
    const broken = await exportedResults(directory, site.origin)
    expect(broken).toMatchObject({
      code: 1,
      output: expect.stringContaining('The element did not match the approved expectation.'),
      stats: { expected: 4, unexpected: 1 },
      failedSteps: [{ tags: expect.arrayContaining(['@appraise-brief:' + journeyId]), image: 'image/png' }],
    })
    // The test tag leads back to the approved test in AppraiseJS.
    const tag = broken.failedSteps[0].tags.find(name => name.startsWith('@appraise-test:'))
    const { portfolioRevision } = await prisma.qualityJourneyScenarioRevision.findFirstOrThrow({
      where: { stableScenarioId: tag?.replace('@appraise-test:', '') },
      include: { portfolioRevision: true },
    })
    expect(portfolioRevision.journeyId).toBe(journeyId)
    expect(site.counts.denied).toBe(0)
  } finally {
    site.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('Blogen uses fresh evidence twice and asks about a missing header', async ({ page, baseURL }) => {
  test.setTimeout(420_000)
  const site = await product()
  await project(blog)
  await prisma.environment.create({ data: { targetProjectId: blog, baseUrl: site.origin, name: 'Public' } })
  const objective =
    'Test Blogen search at ' +
    site.origin +
    '/explore anonymously. Allow read-only header probe Plum, finding Apricot Jam by Apricot, opening /posts/apricot, checking Kumquat for No posts found and a blank query.'
  const review = page.getByRole('button', { name: 'Approve pending scenarios' })
  async function repeated(prepareAfter = false) {
    const started = Date.now()
    const journeyId = await start(page, baseURL!, blog, objective)
    expect(site.counts.explore).toBe(1)
    await restoreApprovedSearch(page, journeyId)
    await expect(review).toBeVisible()
    await metrics(journeyId, started, site.counts)
    expect(site.counts.denied).toBe(0)
    // The brief names this page, so it is explored once and then checked once.
    expect(site.counts.detail).toBe(2)
    const claims = await verifyFresh(journeyId, blog, 4)
    const counts = { ...site.counts }
    await page.reload()
    await expect(review).toBeVisible()
    expect(site.counts).toEqual(counts)
    expect(await verifyFresh(journeyId, blog, 4)).toEqual(claims)
    if (prepareAfter) await prepare(page, journeyId, 4)
    expect(site.counts.denied).toBe(0)
    site.counts.explore = site.counts.detail = 0
    return claims
  }
  try {
    const first = await repeated()
    const second = await repeated(true)
    expect(second).toEqual(first)
    site.removeHeader()
    const changedStart = Date.now()
    const changed = await start(page, baseURL!, blog, objective)
    await restoreApprovedSearch(page, changed)
    const finding = page.getByRole('region', { name: /Potential regression/ })
    await expect(finding).toBeVisible()
    await expect(page.getByRole('button', { name: 'Save answer' })).toHaveCount(0)
    await page.reload()
    await expect(finding).toBeVisible()
    await expect(review).toHaveCount(0)
    const where = { journeyId: changed }
    expect(await prisma.journeyDesignQuestion.count({ where })).toBe(1)
    expect(await prisma.journeyVerification.count({ where: { ...where, status: 'VERIFIED' } })).toBe(3)
    expect(await prisma.qualityJourneyScenarioPortfolioRevision.count({ where })).toBe(0)
    const before = { ...site.counts }
    site.restoreHeader()
    const resume = page.getByRole('button', { name: 'Retry design' })
    expect(site.counts).toEqual(before)
    await resume.click()
    await expect(review).toBeVisible()
    await metrics(changed, changedStart, site.counts)
    expect(site.counts).toEqual({ ...before, explore: before.explore + 1 })
    expect(await prisma.journeyDesignQuestion.count({ where: { ...where, open: true } })).toBe(0)
    expect(await prisma.journeyVerification.count({ where: { ...where, status: 'MISMATCH' } })).toBe(1)
    const verified = await prisma.journeyVerification.findMany({ where: { ...where, status: 'VERIFIED' } })
    expect(verified.map(check => check.claimRevisionId).sort()).toEqual(first)
    expect(verified.filter(check => check.reason === 'RECONCILED_MATCH')).toHaveLength(1)
    expect(await prisma.qualityJourneyAnalysisDecision.count({ where })).toBe(1)
    expect(await prisma.qualityJourneyExecutionConsent.count({ where })).toBe(0)
    expect(site.counts.denied).toBe(0)
  } finally {
    site.close()
  }
})

async function inspectGeneratedWorkspace(page: Page, journeyId: string, projectId: string, expectedCases = 4) {
  const nav = page.getByRole('navigation', { name: 'Saved scenarios' })
  const links = nav.getByRole('link', { name: 'Open scenario' })
  const rows = await prisma.qualityJourneyAutomationMaterialization.findMany({
    where: { journeyId, targetProjectId: projectId, status: 'MATERIALIZED' },
    include: { preparedCapsule: { select: { id: true } } },
  })
  expect(rows).toHaveLength(expectedCases)
  await expect(links).toHaveCount(rows.length)
  await expect(nav.getByRole('link', { name: 'View flow' })).toHaveCount(rows.length)
  const href = await links.first().getAttribute('href')
  const matching = rows.find(
    row =>
      row.preparedCapsule &&
      href === '/test-cases/' + row.testCaseId + '?project=' + projectId + '&capsule=' + row.preparedCapsule.id,
  )
  if (!href || !matching?.testCaseId) throw new Error('The saved scenario link must match a materialized test.')
  const steps = await prisma.testCaseStep.findMany({
    where: { testCaseId: matching.testCaseId },
    orderBy: { order: 'asc' },
  })
  const invocation = JSON.parse(steps[0]!.invocationJson)
  const inspector = page.getByText('Inspect prepared actions', { exact: true })
  await inspector.click()
  await expect(page.getByRole('region', { name: 'Step inspector' }).first()).toContainText(invocation.step.id)
  await inspector.click()
  const detail = await page.context().newPage()
  try {
    await detail.goto(href)
    const lineage = detail.getByRole('region', { name: 'Journey preparation' })
    await expect(lineage).toContainText(matching.scenarioRevisionId)
    const list = detail.getByRole('list', { name: 'Saved test steps' })
    const actions = list.getByRole('region', { name: 'Action function' })
    await expect(actions).toHaveCount(steps.length)
    for (const [index, step] of steps.entries()) {
      const { id, definitionHash } = JSON.parse(step.invocationJson).step
      await expect(actions.nth(index)).toContainText(id)
      await expect(actions.nth(index)).toContainText(definitionHash)
    }
    await expect(detail.getByRole('link', { name: /Edit test scenario/ })).toHaveCount(0)
    await detail.getByRole('link', { name: 'View flow' }).click()
    const selected = detail.getByRole('region', { name: 'Selected saved step' })
    await expect(selected).toContainText(invocation.step.id)
    await detail.reload()
    await expect(selected).toContainText(invocation.step.definitionHash)
    await expect(lineage).toContainText(matching.scenarioRevisionId)
    await detail.getByRole('link', { name: 'View steps' }).click()
    await expect(detail).toHaveURL(new URL(href, page.url()).href)
    await expect(lineage).toContainText(matching.scenarioRevisionId)
  } finally {
    await detail.close()
  }
  expect(await prisma.testCase.count({ where: { targetProjectId: projectId } })).toBe(expectedCases)
  expect(await prisma.qualityJourneyExecutionConsent.count({ where: { journeyId } })).toBe(0)
}

async function prepare(page: Page, journeyId: string, count: number, inspectProjectId?: string) {
  const where = { journeyId }
  const verified = { ...where, status: 'VERIFIED' }
  const before = await prisma.journeyVerification.count({ where: verified })
  expect(await prisma.qualityJourneyPreparedRuntimeCapsule.count({ where })).toBe(0)
  await page.getByRole('button', { name: 'Approve pending scenarios' }).click()
  await expect(page.getByText('Inspect prepared actions', { exact: true })).toBeVisible()
  await expect(
    page.getByText(`${count === 1 ? '1 test is' : count + ' tests are'} prepared. Nothing has run yet.`),
  ).toBeVisible()
  const prepared = await prisma.qualityJourneyPreparedRuntimeCapsule.findMany({ where })
  expect(prepared).toHaveLength(count)
  expect(
    await prisma.journeyDesignCheckpoint.count({
      where: { ...where, operation: 'preparation_recheck', status: 'VERIFIED' },
    }),
  ).toBe(1)
  expect(await prisma.journeyVerification.count({ where: verified })).toBe(before + count)
  expect(await prisma.qualityJourneyExecutionConsent.count({ where })).toBe(0)
  expect(await prisma.qualityJourneyExecutionCycle.count({ where })).toBe(0)
  if (inspectProjectId) await inspectGeneratedWorkspace(page, journeyId, inspectProjectId)
  await page.getByRole('button', { name: 'Review run permission' }).click()
  const allow = page.getByRole('button', { name: 'Allow and run these tests' })
  await expect(allow).toBeEnabled()
  const scope = page.getByRole('region', { name: 'Reviewed run scope' })
  await scope.getByText('Details', { exact: true }).click()
  const consent = await prisma.qualityJourneyExecutionConsent.findFirstOrThrow({ where })
  expect(consent).toMatchObject({ status: 'REQUESTED', grantedAt: null, usedAt: null })
  await expect(scope).toContainText(consent.scopeHash)
  await expect(scope.getByRole('list', { name: 'Approved tests' }).getByRole('listitem')).toHaveCount(count)
  for (const item of prepared) await expect(scope).toContainText(item.id)
  expect(await prisma.qualityJourneyExecutionCycle.count({ where })).toBe(0)
  return { allow, prepared, consent }
}

async function changeInventoryBinding(page: Page, journeyId: string, site: Awaited<ReturnType<typeof product>>) {
  const where = { journeyId, targetProjectId: shop }
  const portfolios = () =>
    prisma.qualityJourneyScenarioPortfolioRevision.findMany({
      where,
      orderBy: { revision: 'asc' },
      include: { scenarios: true, decisions: true },
    })
  const review = page.getByRole('button', { name: 'Approve pending scenarios' })
  site.changeInventory()
  await review.click()
  const question = page.getByRole('region', { name: /Control changed/ })
  await expect(question).toBeVisible()
  expect((await prisma.journeyDesignQuestion.findFirstOrThrow({ where })).reason).toBe('BINDING_CHANGED')
  const [approved] = await portfolios()
  expect(approved.status).toBe('APPROVED')
  expect(approved.decisions.map(item => item.decision)).toEqual(['APPROVED'])
  expect(await prisma.qualityJourneyPreparedRuntimeCapsule.count({ where })).toBe(0)
  expect(await prisma.qualityJourneyExecutionConsent.count({ where })).toBe(0)
  expect(site.counts.inventory).toBe(3)
  await question.getByRole('button', { name: 'Request a fresh scenario review' }).click()
  const resume = page.getByRole('button', { name: 'Resume design' })
  expect(site.counts.inventory).toBe(3)
  await resume.click()
  await expect(review).toBeVisible()
  expect(site.counts.inventory).toBe(4)
  const revisions = await portfolios()
  expect(revisions).toHaveLength(2)
  expect(revisions[0]).toEqual(approved)
  const successor = revisions[1]
  expect(successor.status).toBe('IN_REVIEW')
  expect(successor.predecessorPortfolioRevisionId).toBe(approved.id)
  expect(successor.decisions).toHaveLength(0)
  expect(successor.scenarios).toHaveLength(1)
  const prior = approved.scenarios[0]
  const next = successor.scenarios[0]
  expect(next.stableScenarioId).toBe(prior.stableScenarioId)
  expect(next.scenarioRevisionId).not.toBe(prior.scenarioRevisionId)
  const pin = (json: string) => designPinSchema.parse(JSON.parse(JSON.parse(json).feasibilityNotes[0]))
  const earlier = pin(prior.enrichmentJson)
  const current = pin(next.enrichmentJson)
  expect(current.verificationId).not.toBe(earlier.verificationId)
  expect(current.mappingHash).not.toBe(earlier.mappingHash)
  expect(current.evidenceHash).not.toBe(earlier.evidenceHash)
  expect(
    await prisma.journeyVerification.count({
      where: { ...where, id: current.verificationId, status: 'VERIFIED', claimRevisionId: current.claimRevisionId },
    }),
  ).toBe(1)
  expect(await prisma.qualityJourneyAnalysisDecision.count({ where: { journeyId } })).toBe(1)
  const prepared = await prepare(page, journeyId, 1)
  expect(JSON.parse(prepared.prepared[0].manifestJson).sourceScenarioRevisionId).toBe(next.scenarioRevisionId)
  const final = await portfolios()
  expect(final[0]).toEqual(approved)
  expect(final[1].decisions.map(item => [item.decision, item.carriedFromDecisionId])).toEqual([['APPROVED', null]])
  return prepared
}

test('an unrelated inventory project requires a fresh review when the visible label moves', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(240_000)
  const site = await product(true)
  const workspace = await mkdtemp(join(tmpdir(), 'journey-inventory-'))
  try {
    await project(shop, workspace)
    await prisma.environment.create({ data: { targetProjectId: shop, baseUrl: site.origin, name: 'Public inventory' } })
    const started = Date.now()
    const journeyId = await start(
      page,
      baseURL!,
      shop,
      'Test inventory at ' +
        site.origin +
        '/inventory. Check that Show stock is visible to anonymous visitors. Read only.',
    )
    await expect(page.getByRole('form', { name: 'Design scope' })).toHaveCount(0)
    const review = page.getByRole('button', { name: 'Approve pending scenarios' })
    await expect(review).toBeVisible()
    await metrics(journeyId, started, site.counts)
    await verifyFresh(journeyId, shop, 1)
    expect(site.counts).toEqual({ inventory: 2, explore: 0, detail: 0, denied: 0 })
    const prepared = await changeInventoryBinding(page, journeyId, site)
    expect(site.counts).toEqual({ inventory: 5, explore: 0, detail: 0, denied: 0 })
    if (process.env.E2E_RUN_LOCAL_INVENTORY === '1') {
      await test.step('run the sealed read-only inventory check on this listener only', async () => {
        await runInventory(site, journeyId, prepared)
      })
    }
  } finally {
    site.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

async function runInventory(
  site: Awaited<ReturnType<typeof product>>,
  journeyId: string,
  { consent, prepared, allow }: Awaited<ReturnType<typeof prepare>>,
) {
  const where = { targetProjectId: shop, journeyId }
  const scope = JSON.parse(consent.scopeJson)
  const manifest = JSON.parse(prepared[0].manifestJson)
  const environment = await prisma.environment.findFirstOrThrow({ where: { targetProjectId: shop } })
  expect(site.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
  expect(environment).toMatchObject({
    baseUrl: site.origin,
    username: null,
    passwordEnvironmentVariable: null,
    credentialState: 'NONE',
    apiBaseUrl: null,
  })
  expect(consent).toMatchObject(where)
  expect(prepared[0]).toMatchObject(where)
  expect(scope).toMatchObject({
    checkpoint: 'START_EXECUTION:' + environment.id + ':CHROMIUM',
    preparedRuntimeCapsuleIds: [prepared[0].id],
    actions: ['MATERIAL_OR_UNREVIEWED_EFFECT:browser.navigation.goto@1'],
  })
  expect(manifest.steps.map((step: { operation: { id: string } }) => step.operation.id)).toEqual([
    'browser.navigation.goto',
    'browser.navigation.assertion.assert.url.route.equals',
    'browser.synchronization.wait.for.element.state',
    'browser.assertions.visible',
    'browser.text.assertion.assert.element.equals.text',
  ])
  expect(manifest.steps[0].parameters).toEqual([{ name: 'url', type: 'string', value: site.origin + '/inventory' }])
  await allow.click()
  await expect.poll(() => site.counts.inventory).toBe(6)
  const cycles = await prisma.qualityJourneyExecutionCycle.findMany({ where, include: { testRuns: true } })
  expect(cycles).toHaveLength(1)
  expect(cycles[0].testRuns).toHaveLength(1)
  const testRunId = cycles[0].testRuns[0].testRunId
  await expect
    .poll(async () => {
      const run = await prisma.testRun.findUniqueOrThrow({ where: { id: testRunId } })
      return [run.status, run.result]
    })
    .toEqual(['COMPLETED', 'PASSED'])
  expect(await prisma.runtimeCapsuleExecutionAttempt.count({ where: { testRunId } })).toBe(1)
  expect(site.counts).toEqual({ inventory: 6, explore: 0, detail: 0, denied: 0 })
}

test('required browser exploration loads a dynamic feature before the first question and reuses it on clarification', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(160000)
  const id = '00000000-0000-4000-8000-000000000333'
  const hits: string[] = []
  const server = createServer((req, res) => {
    hits.push(req.method + ' ' + req.url)
    res.setHeader('Content-Type', 'text/html')
    if (req.url === '/') return res.end('<main><a href="/explore">Explore</a><a href="/private">Private</a></main>')
    if (req.url === '/explore') return res.end('<main></main><script src="/bundle.js"></script>')
    if (req.url === '/bundle.js')
      return res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(`
      fetch('/api/ui').then(r=>r.json()).then(data=>document.querySelector('main').innerHTML=data.html)
    `)
    if (req.url === '/api/ui')
      return res
        .writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ html: '<input type="search" aria-label="Search posts" value="raw-private-value">' }))
    return res.writeHead(403).end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const baseUrl = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
    await project(id)
    await prisma.environment.create({ data: { targetProjectId: id, baseUrl, name: 'Public' } })
    await page.context().addCookies([{ name: 'appraise-active-project', value: id, url: baseURL! }])
    await page.goto('/quality-journeys/new?project=' + id + '&assistant=CHATGPT')
    await page.getByRole('textbox', { name: 'What do you want to validate?' }).fill('Check dynamic search for posts')
    const permission = page.getByRole('checkbox', { name: /Explore the app before/ })
    await expect(permission).toHaveCount(0)
    await expect(page.getByText(/Appraise explores up to three/)).toHaveCount(0)
    expect(hits).toEqual([])
    await page.getByRole('button', { name: 'Start journey', exact: true }).click()
    const answer = page.getByRole('button', { name: /All posts, recommended/ })
    await answer.waitFor()
    expect(hits).toEqual(['GET /', 'GET /explore', 'GET /bundle.js', 'GET /api/ui'])
    await answer.click()
    await page.getByRole('button', { name: 'Approve criteria' }).waitFor()
    await expect(page.getByText(/Pages explored · 2 of 2/)).toBeVisible()
    expect(hits).toHaveLength(4)
    await page.getByRole('button', { name: 'Approve criteria' }).click()
    await expect(page.getByRole('form', { name: 'Design scope' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Approve pending scenarios' })).toBeVisible()
    expect(hits.slice(4)).toEqual(['GET /explore', 'GET /bundle.js', 'GET /api/ui'])
    await expect(page.getByText('raw-private-value')).toHaveCount(0)
  } finally {
    server.close()
  }
})

/** Downloads a project's prepared tests. The exported folder reuses this repository's modules. */
async function downloadTests(page: Page, targetProjectId: string, workspace: string) {
  await page.goto('/collaboration/export-ci?project=' + targetProjectId)
  const downloading = page.waitForEvent('download')
  await page.getByRole('region', { name: 'Download tests' }).getByRole('link', { name: 'Download tests' }).click()
  const zip = join(workspace, 'export.zip')
  await (await downloading).saveAs(zip)
  expect(await runOutside('unzip', ['-q', zip, '-d', workspace], workspace)).toMatchObject({ code: 0 })
  const directory = join(workspace, 'appraise-playwright')
  await symlink(resolve('node_modules'), join(directory, 'node_modules'), 'dir')
  return directory
}

async function shopSite() {
  const pages: Record<string, string> = {
    '/products': '<h1>Pens</h1><a href="/cart">View cart</a><p></p><script src="CDN"></script>',
    script: `document.querySelector('a').insertAdjacentHTML('beforebegin', '<button>Show sizes</button>')
      document.querySelector('button').onclick = () => {
        document.querySelector('p').textContent = 'Total: $25 (50% off)'
      }`,
    '/cart': '<h1>Your cart</h1>',
    '/cart/empty': '<h1>Your cart is empty</h1>',
    '/cart/full': '<h1>Your cart</h1><p>Pens: 2 / Total: $5.00</p>',
  }
  const denied: string[] = []
  const visits: string[] = []
  // The product page draws its button with a script from another address, as shops do with a CDN.
  const cdn = createServer((_req, res) => res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(pages.script))
  cdn.listen(0, '127.0.0.1')
  await once(cdn, 'listening')
  // Ordinary background work that says nothing about the page: a visit counter, a sign-in check, a video and live reload.
  const extras = `<iframe src="https://video.invalid/1"></iframe><script>
    fetch('/api/visit', { method: 'POST', body: '{}' }).catch(() => {})
    fetch('/api/me').catch(() => {})
    try { new WebSocket('ws://' + location.host + '/live') } catch {}
  </script>`
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.setHeader('Cache-Control', 'no-store')
    if (req.url === '/api/me') return res.writeHead(401).end()
    if (req.url === '/api/visit') {
      visits.push(req.method + ' ' + req.url)
      return res.writeHead(204).end()
    }
    const body = req.method === 'GET' && !req.headers.cookie && pages[req.url ?? '']
    if (body) return res.end(`<!DOCTYPE html><title>Pen shop</title><main>${body}</main>${extras}`)
    if (req.url !== '/favicon.ico') denied.push(req.method + ' ' + req.url)
    res.writeHead(404).end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  pages['/products'] = pages['/products'].replace(
    'CDN',
    'http://127.0.0.1:' + (cdn.address() as AddressInfo).port + '/shop.js',
  )
  return {
    origin: 'http://127.0.0.1:' + (server.address() as AddressInfo).port,
    denied,
    visits,
    emptyFullCart: () => {
      pages['/cart/full'] = pages['/cart/empty']
    },
    close: () => {
      cdn.close()
      server.close()
    },
  }
}

test('one Journey checks four pages of a shop, from its brief to its results and exported tests', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(420_000)
  const site = await shopSite()
  const workspace = await mkdtemp(join(tmpdir(), 'journey-pages-'))
  const id = randomUUID()
  // Set a folder to keep pictures of each step for a person to look at.
  const photo = (name: string) =>
    process.env.E2E_SCREENSHOTS && page.screenshot({ path: join(process.env.E2E_SCREENSHOTS, name + '.png') })
  try {
    await project(id, workspace)
    await prisma.environment.create({ data: { targetProjectId: id, baseUrl: site.origin, name: 'Public' } })
    const brief = `Check shopping at ${site.origin}/products, /cart/empty and /cart/full.`
    const journeyId = await startFromChat(page, baseURL!, id, 'Test the pen shop', brief)

    const approve = page.getByRole('button', { name: 'Approve criteria' })
    await expect(approve).toBeEnabled()
    await expect(page.getByRole('region', { name: 'Pages to check' }).getByRole('listitem')).toHaveText([
      '/products',
      '/cart/empty',
      '/cart/full',
    ])
    await expect(page.getByText('Page controls other than Show sizes and View cart', { exact: true })).toBeVisible()
    // Each stage opens, shares what the agent noticed, and closes with the outcome. The messages stay.
    const said = page.getByRole('list', { name: 'Stage messages' }).last().locator('> li')
    await expect(said).toHaveText([
      'I’m starting with your brief. I’ll turn it into criteria for you to approve.',
      'Opened 3 pages in the browser',
      'Your brief names the pages to check, so I’m keeping to those.',
      'Each page has its own expected text, so I’m writing one criterion for each.',
      /^Your brief is now 4 criteria, covering 4 pages\./,
    ])
    await photo('1-criteria')
    await approve.click()
    const liveBrowser = page.getByRole('figure', { name: 'Live browser' })
    await expect(liveBrowser.getByRole('img', { name: 'The page the agent is looking at' })).toBeVisible()
    await photo('2-live-browser')
    await expect(page.getByRole('button', { name: 'Approve pending scenarios' })).toBeVisible()
    await expect(liveBrowser).toHaveCount(0)
    await photo('2-scenarios')
    await verifyFresh(journeyId, id, 4)

    await expect(page.getByRole('region', { name: 'Proposed test placement' })).toBeVisible()
    expect(await prisma.testCase.count({ where: { targetProjectId: id } })).toBe(0)
    const { allow } = await prepare(page, journeyId, 4, id)
    await photo('3-run-permission')
    await allow.click()
    await expect
      .poll(
        async () => {
          const runs = await prisma.testRun.findMany({ where: { targetProjectId: id } })
          return runs.map(run => [run.status, run.result, run.evidenceHealth])
        },
        { timeout: 120_000 },
      )
      .toEqual([['COMPLETED', 'PASSED', 'valid']])
    await expect(page.getByRole('button', { name: 'Approve report and close journey' })).toBeVisible()
    await expect(said).toHaveText([
      'The tests have finished. I’m comparing the results with your criteria.',
      'I’m comparing each result with its approved criterion.',
      'The results are clear, so I’m writing the report.',
      'I checked the results against 4 criteria: 4 passed.',
    ])
    await photo('4-report')
    await page.getByRole('button', { name: 'Approve report and close journey' }).click()
    await expect(page.getByRole('heading', { name: 'All 4 requirements passed' })).toBeVisible()
    await photo('5-results')
    // Exploring, design checks and the run never sent the page's own write.
    expect(site.visits).toEqual([])

    const directory = await downloadTests(page, id, workspace)
    expect(await exportedResults(directory, site.origin)).toMatchObject({ code: 0, stats: { expected: 4 } })
    site.emptyFullCart()
    expect(await exportedResults(directory, site.origin)).toMatchObject({
      code: 1,
      stats: { expected: 3, unexpected: 1 },
    })
    expect(site.denied).toEqual([])
  } finally {
    site.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('a cart brief says which page it cannot check, before and after approval', async ({ page, baseURL }) => {
  test.setTimeout(300_000)
  const id = randomUUID()
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    if (req.method !== 'GET') return res.writeHead(403).end()
    if (req.url === '/cart')
      return res.end(`<title>Cart</title><main><h1>Cart</h1><button>Show items</button>
        <a href="/cart/empty">Empty cart</a><a href="/cart/full">Full cart</a></main>`)
    if (req.url === '/cart/empty') return res.end('<title>Cart</title><main><h1>Your cart is empty</h1></main>')
    if (req.url === '/cart/full') return res.end('<title>Cart</title><main><h1>Your cart is full</h1></main>')
    res.writeHead(404).end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
    await project(id)
    await prisma.environment.create({ data: { targetProjectId: id, baseUrl: origin, name: 'Public' } })
    const brief = `Check the cart at ${origin}/cart and /cart/empty.`
    const unsupported = page.getByRole('region', { name: 'Criteria Appraise can’t check' })
    const approve = page.getByRole('button', { name: 'Approve criteria' })
    const scenarios = page.getByRole('button', { name: 'Approve pending scenarios' })
    const begin = async () => {
      await page.context().addCookies([{ name: 'appraise-active-project', value: id, url: baseURL! }])
      await page.goto('/quality-journeys/new?project=' + id + '&assistant=CHATGPT')
      await page.getByRole('textbox', { name: 'What do you want to validate?' }).fill(brief)
      await page.getByRole('button', { name: 'Start journey', exact: true }).click()
      await expect(approve).toBeVisible()
      return new URL(page.url()).pathname.split('/').at(-1)!
    }

    await test.step('the review names the criteria and asks for ones Appraise can check', async () => {
      const journeyId = await begin()
      await expect(unsupported.getByRole('listitem')).toHaveText(['Open /cart/full.'])
      await expect(approve).toBeDisabled()
      // Working alone doesn't extend to criteria Appraise can't check. They wait for the person.
      await page.getByRole('button', { name: 'Autonomy: Ask at each step' }).click()
      await page.getByRole('radio', { name: 'Ask before changes' }).click()
      await page.keyboard.press('Escape')
      const dial = page.getByRole('button', { name: 'Autonomy: Ask before changes' })
      await expect(dial).toBeEnabled()
      await expect(unsupported.getByRole('listitem')).toHaveText(['Open /cart/full.'])
      expect(await prisma.qualityJourneyAnalysisDecision.count({ where: { journeyId } })).toBe(0)
      await dial.click()
      await page.getByRole('radio', { name: 'Ask at each step' }).click()
      await page.keyboard.press('Escape')
      await expect(page.getByRole('button', { name: 'Autonomy: Ask at each step' })).toBeEnabled()
      await unsupported.getByRole('button', { name: 'Ask for criteria Appraise can check' }).click()
      await expect(approve).toBeEnabled()
      await expect(unsupported).toHaveCount(0)
      await approve.click()
      await expect(scenarios).toBeVisible()
      await verifyFresh(journeyId, id, 2)
    })

    await test.step('a Journey approved before this check returns to review and continues', async () => {
      const journeyId = await begin()
      const design = { where: { journeyId } }
      // Earlier versions accepted this approval. Pause the check to save the same approved state.
      await prisma.journeyDesign.update({ ...design, data: { status: 'PAUSED' } })
      await page.reload()
      await approve.click()
      await expect
        .poll(async () => (await prisma.qualityJourney.findUniqueOrThrow({ where: { id: journeyId } })).stage)
        .toBe('DISCOVERY')
      await prisma.journeyDesign.update({ ...design, data: { status: 'WAITING' } })
      await page.reload()
      await expect(unsupported.getByRole('listitem')).toHaveText(['Open /cart/full.'])
      await unsupported.getByRole('button', { name: 'Change criteria' }).click()
      await expect(approve).toBeEnabled()
      await approve.click()
      await expect(scenarios).toBeVisible()
      expect(await prisma.qualityJourneyAnalysisDecision.count({ where: { journeyId } })).toBe(2)
      expect(await prisma.qualityJourneyExecutionConsent.count({ where: { journeyId } })).toBe(0)
    })
  } finally {
    server.close()
  }
})

/** Cookie-bearing real-shop analogue by default. Direct anonymous transport uses a single
 * isolated synthetic fixture state only; a separate negative proves cookie-bearing responses cannot produce a verdict. */
async function cartShop(port = 0, anonymous = false, session = false, invalidSession = false) {
  const products: Record<string, string> = { '/jam': 'Apricot Jam', '/cake': 'Plum Cake', '/bread': 'Rye Bread' }
  const changes: string[] = []
  const carts = new Map<string, string>()
  const counts = { cartReads: 0, cookieRequests: 0 }
  let isolatedItem: string | undefined
  const server = await ownedJourneyServer(port, async (req, res) => {
    if (req.headers.cookie) counts.cookieRequests++
    if (req.method === 'GET' && (req.url === '/cart' || req.url === '/orders/confirmed')) counts.cartReads++
    let body = ''
    for await (const chunk of req) body += chunk
    if (req.method === 'POST' && ['/api/items', '/api/orders'].includes(req.url!)) {
      changes.push(req.url + ' ' + JSON.parse(body).product)
      if (anonymous) {
        isolatedItem = products[JSON.parse(body).product]
        return res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"ok":true}')
      }
      const visitor = randomUUID()
      carts.set(visitor, products[JSON.parse(body).product])
      return res
        .writeHead(200, {
          'Content-Type': 'application/json',
          'Set-Cookie': `visitor=${visitor}; Path=/; HttpOnly${session ? '; Secure; SameSite=Strict' : ''}${invalidSession ? '; Domain=127.0.0.1' : ''}`,
        })
        .end('{"ok":true}')
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    if (req.method !== 'GET') return res.writeHead(403).end()
    const item = anonymous ? isolatedItem : carts.get(/visitor=([\w-]+)/.exec(req.headers.cookie ?? '')?.[1] ?? '')
    if (req.url === '/cart')
      return res.end(
        `<title>Cart</title><main><h1>Your cart</h1><p>${item ? item + ' is in your cart' : 'Empty'}</p></main>`,
      )
    if (req.url === '/orders/confirmed')
      return res.end(
        `<title>Order</title><main><h1>Thank you</h1><p>${item ? item + ' is on its way' : 'No order'}</p></main>`,
      )
    if (!products[req.url!]) return res.writeHead(404).end()
    const order = req.url === '/bread'
    res.end(`<title>Shop</title><main><h1>${products[req.url!]}</h1><button type="button">${order ? 'Place order' : 'Add to cart'}</button></main>
      <script>document.querySelector('button').onclick = async () => {
        const response = await fetch('${order ? '/api/orders' : '/api/items'}', { method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ product: location.pathname, quantity: 1 }) })
        if (response.ok) location.href = '${order ? '/orders/confirmed' : '/cart'}'
      }</script>`)
  })
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  return {
    origin: nativeJourneyOrigin(port) + (server.address() as AddressInfo).port,
    changes,
    counts,
    close: () => server.close(),
  }
}

if (process.env.APPRAISE_E2E_NATIVE_MUTATION_PERMISSION === '1') {
  for (const engine of ['PLAYWRIGHT', 'SELENIUM'] as const)
    for (const decision of directHttpsJourney
      ? (['ALLOWED', 'REFUSED', 'COOKIE_BLOCKED'] as const)
      : (['ALLOWED', 'REFUSED'] as const)) {
      const label = engine === 'PLAYWRIGHT' ? 'Playwright' : 'Selenium'
      test('native approved ' + label + ' one-click permission ' + decision, async ({ page, baseURL }) => {
        test.setTimeout(360000)
        const site = await cartShop(
          43218,
          directHttpsJourney && !directSessionJourney && decision !== 'COOKIE_BLOCKED',
          directSessionJourney,
          directSessionJourney && decision === 'COOKIE_BLOCKED',
        )
        const allowWrite = decision !== 'REFUSED'
        const workspace = await mkdtemp(join(tmpdir(), 'native-cart-permission-'))
        const id = randomUUID()
        try {
          await project(id, workspace)
          await prisma.targetProject.update({ where: { id }, data: { automationFramework: engine } })
          await prisma.environment.create({ data: { targetProjectId: id, baseUrl: site.origin, name: 'Owned cart' } })
          const journeyId = await start(
            page,
            baseURL!,
            id,
            'Check one owned cart activation at ' + site.origin + '/jam',
          )
          const where = { journeyId, targetProjectId: id }
          await expect(page.getByRole('button', { name: 'Approve pending scenarios' })).toBeVisible()
          expect(site.changes).toEqual([])
          await page.getByRole('button', { name: 'Approve pending scenarios' }).click()
          await expect(page.getByText('Inspect prepared actions', { exact: true })).toBeVisible()
          const panel = await openSourceExport(page)
          await panel.getByRole('button', { name: 'Prepare and review native source' }).click()
          await expect(panel.getByRole('link', { name: 'Download exact retained source' })).toBeVisible()
          const binding = await prisma.engineNativeJourneyBinding.findFirstOrThrow({ where })
          expect(site.changes).toEqual([])
          await page.getByRole('button', { name: 'Review run permission' }).click()
          const allowRun = page.getByRole('button', { name: 'Allow and run these tests' })
          await expect(allowRun).toBeEnabled()
          const consent = await prisma.qualityJourneyExecutionConsent.findFirstOrThrow({ where })
          expect(JSON.parse(consent.scopeJson).nativePolicyScopes).toEqual({
            [binding.preparedCapsuleId]: directSessionJourney
              ? 'https-direct-session-authorized-per-request-v1'
              : directHttpsJourney
                ? 'https-direct-authorized-per-request-v1'
                : httpsJourney
                  ? 'https-loopback-per-request-v1'
                  : 'http-loopback-per-request-v1',
          })
          if (httpsJourney) {
            expect(JSON.parse(consent.scopeJson).nativeTlsTrustHashes).toEqual({
              [binding.preparedCapsuleId]: tlsTrustHash,
            })
          }
          await allowRun.click()
          const permission = page.getByRole('group', { name: /Allow this test to change data on 127\.0\.0\.1/ })
          await expect(permission).toContainText('POST /api/items', { timeout: 120000 })
          expect(site.changes).toEqual([])
          const pending = await prisma.engineNativeRunPermission.findFirstOrThrow({
            where: { targetProjectId: id, status: 'WAITING' },
          })
          expect(pending).toMatchObject({ origin: site.origin, method: 'POST', path: '/api/items' })
          const beforeDecision = { ...site.counts }
          await permission.getByRole('button', { name: allowWrite ? 'Allow once' : 'Don’t allow' }).click()
          await expect
            .poll(async () => (await prisma.qualityJourneyExecutionCycle.findFirst({ where }))?.status, {
              timeout: 180000,
            })
            .toBe('COMPLETED')
          const cycle = await prisma.qualityJourneyExecutionCycle.findFirstOrThrow({
            where,
            include: {
              testRuns: { include: { testRun: { include: { engineNativeQualification: true } } } },
              evidenceReceipts: true,
            },
          })
          const run = cycle.testRuns[0].testRun
          expect(run.result).toBe(decision === 'ALLOWED' ? 'PASSED' : 'BLOCKED')
          const row = await prisma.engineNativeRunPermission.findUniqueOrThrow({
            where: { requestId: pending.requestId },
          })
          expect(row.status).toBe(allowWrite ? 'ALLOWED' : 'REFUSED')
          expect(row.decisionSource).toBe('UI')
          expect(site.changes).toEqual(allowWrite ? ['/api/items /jam'] : [])
          if (directHttpsJourney) {
            if (directSessionJourney && decision === 'ALLOWED') {
              expect(site.counts.cookieRequests).toBeGreaterThan(beforeDecision.cookieRequests)
              expect(run.engineNativeQualification?.reportText).toContain('ephemeral-exact-origin-cookie-v1')
            } else expect(site.counts.cookieRequests).toBe(beforeDecision.cookieRequests)
            if (decision !== 'ALLOWED') expect(site.counts.cartReads).toBe(beforeDecision.cartReads)
            else expect(site.counts.cartReads).toBeGreaterThan(beforeDecision.cartReads)
          }
          expect(run.engineNativeQualification?.policyScope).toBe(
            directSessionJourney
              ? 'https-direct-session-authorized-per-request-v1'
              : directHttpsJourney
                ? 'https-direct-authorized-per-request-v1'
                : httpsJourney
                  ? 'https-loopback-per-request-v1'
                  : 'http-loopback-per-request-v1',
          )
          if (httpsJourney) expect(run.engineNativeQualification?.tlsTrustHash).toBe(tlsTrustHash)
          expect(await prisma.runtimeCapsule.count({ where: { testRunId: run.id } })).toBe(0)
          expect(cycle.evidenceReceipts).toHaveLength(1)
          expect(
            (await prisma.qualityJourneyExecutionConsent.findUniqueOrThrow({ where: { id: consent.id } })).status,
          ).toBe('CONSUMED')
          if (decision === 'ALLOWED') expect(run.engineNativeQualification?.reportText).toContain(pending.requestId)
        } catch (error) {
          const logs = await prisma.engineNativeRunPermission.findMany({
            where: { targetProjectId: id },
            select: { status: true, decisionSource: true, method: true },
          })
          const runs = await prisma.testRun.findMany({
            where: { targetProjectId: id },
            select: {
              status: true,
              result: true,
              engineNativeQualification: {
                select: { status: true, errorMessage: true, resultJson: true, reportText: true },
              },
            },
          })
          console.log(
            'Controlled native mutation failure',
            JSON.stringify({
              logs,
              runs: runs.map(run => ({
                ...run,
                engineNativeQualification: run.engineNativeQualification
                  ? {
                      ...run.engineNativeQualification,
                      reportText: run.engineNativeQualification.reportText?.slice(0, 3500),
                    }
                  : null,
              })),
              changes: site.changes,
              alerts: await page.getByRole('alert').allTextContents(),
              view: (
                await page
                  .locator('body')
                  .innerText()
                  .catch(() => '')
              ).slice(-3000),
            }).slice(0, 6500),
          )
          throw error
        } finally {
          site.close()
          await rm(workspace, { recursive: true, force: true })
        }
      })
    }
}

test('a run pauses before each change, sends only what a person allows, and the export skips changes', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(300_000)
  const site = await cartShop()
  const workspace = await mkdtemp(join(tmpdir(), 'journey-permission-'))
  const id = randomUUID()
  // Set only to keep pictures of this flow.
  const pictures = process.env.APPRAISE_E2E_PICTURES
  const picture = async (name: string) => {
    if (pictures) await page.screenshot({ path: join(pictures, name + '.png') })
  }
  try {
    await project(id, workspace)
    await prisma.environment.create({ data: { targetProjectId: id, baseUrl: site.origin, name: 'Shop' } })
    await start(page, baseURL!, id, `Check adding to the cart at ${site.origin}/jam, /cake and /bread.`)

    const review = page.getByRole('button', { name: 'Approve pending scenarios' })
    await expect(review).toBeVisible()
    await expect(
      page
        .getByText(/The run pauses and asks you before it sends POST \/api\/(?:items|orders)\./)
        .filter({ visible: true })
        .first(),
    ).toBeVisible()
    await picture('1-scenario-review')
    await review.click()
    await page.getByRole('button', { name: 'Review run permission' }).click()
    await page.getByRole('button', { name: 'Allow and run these tests' }).click()

    const request = page.getByRole('group', { name: /Allow this test to change data on 127\.0\.0\.1/ })
    // Refuse the cake. Allow the jam and the order. The run decides which test asks first.
    const waiting = new Set(['/jam', '/cake', '/bread'])
    const allowed: string[] = []
    while (waiting.size) {
      await expect(request).toContainText(new RegExp([...waiting].join('|')))
      expect(site.changes).toEqual(allowed)
      const text = await request.innerText()
      const item = [...waiting].find(path => text.includes(path))!
      const order = item === '/bread'
      expect(text).toContain(order ? 'POST /api/orders' : 'POST /api/items')
      expect(text.includes('It may be impossible to undo.')).toBe(order)
      await request.scrollIntoViewIfNeeded()
      await picture('2-permission-' + item.slice(1))
      waiting.delete(item)
      if (item !== '/cake') allowed.push((order ? '/api/orders ' : '/api/items ') + item)
      await request.getByRole('button', { name: item === '/cake' ? 'Don’t allow' : 'Allow once' }).click()
    }
    await expect(request).toHaveCount(0)

    const run = () => prisma.testRun.findFirstOrThrow({ where: { targetProjectId: id }, include: { testCases: true } })
    await expect.poll(async () => (await run()).status).toBe('COMPLETED')
    expect((await run()).testCases.map(item => item.result).sort()).toEqual(['FAILED', 'PASSED', 'PASSED'])
    expect(site.changes).toEqual(allowed)
    await page.goto(`/test-runs/${(await run()).id}?project=${id}`)
    await expect(page.getByText(/Permission refused\. Appraise did not send the change/).first()).toBeVisible()
    await picture('3-refused-result')

    const directory = await downloadTests(page, id, workspace)
    expect(await exportedResults(directory, site.origin)).toMatchObject({ code: 0, stats: { expected: 0, skipped: 3 } })
    expect(site.changes).toEqual(allowed)

    await test.step('a rerun allowed in chat stays there and still asks before it changes data', async () => {
      await page.goto('/conversations/new?project=' + id)
      const composer = page.getByRole('textbox', { name: 'Message the assistant' })
      const messages = page.getByRole('list', { name: 'Messages' })
      const say = async (text: string) => {
        const replies = messages.locator('li[data-role="APPRAISE"]')
        const count = await replies.count()
        await composer.fill(text)
        await composer.press('Enter')
        await expect(replies).toHaveCount(count + 1)
      }
      await say('Show recent failed runs')
      await say('Rerun that check')
      await messages.getByRole('button', { name: 'Allow and rerun' }).scrollIntoViewIfNeeded()
      await picture('4-rerun-review')
      const chat = page.url()
      await messages.getByRole('button', { name: 'Allow and rerun' }).click()
      await expect(request).toContainText('POST /api/items')
      expect(site.changes).toEqual(allowed)
      await request.scrollIntoViewIfNeeded()
      await picture('5-rerun-asks')
      await request.getByRole('button', { name: 'Allow once' }).click()
      await expect(messages).toContainText('The rerun passed.')
      expect(site.changes).toEqual([...allowed, '/api/items /cake'])
      expect(page.url()).toBe(chat)
      await picture('6-rerun-passed')

      const again = await downloadTests(page, id, await mkdtemp(join(workspace, 'after-rerun-')))
      expect(await exportedResults(again, site.origin)).toMatchObject({ code: 0, stats: { expected: 0, skipped: 3 } })
      await picture('7-export-after-rerun')
    })
  } finally {
    site.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('the autonomy setting decides what a Journey asks, and full autonomy sends changes without asking', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(420_000)
  const site = await cartShop()
  const pictures = process.env.APPRAISE_E2E_PICTURES
  const picture = async (name: string) => {
    if (pictures) await page.screenshot({ path: join(pictures, name + '.png') })
  }
  const dial = (label: string) => page.getByRole('button', { name: 'Autonomy: ' + label })
  const choose = async (from: string, to: string) => {
    await dial(from).last().click()
    await page.getByRole('radio', { name: to }).click()
    await page.keyboard.press('Escape')
    await expect(dial(to).last()).toBeVisible()
  }
  const passes = async (id: string) => {
    const run = () => prisma.testRun.findFirst({ where: { targetProjectId: id }, include: { testCases: true } })
    await expect.poll(async () => (await run())?.status, { timeout: 180_000 }).toBe('COMPLETED')
    expect((await run())!.testCases.map(item => item.result)).toEqual(['PASSED', 'PASSED', 'PASSED'])
  }
  const everyChange = ['/api/items /cake', '/api/items /jam', '/api/orders /bread']
  const brief = `Check adding to the cart at ${site.origin}/jam, /cake and /bread.`
  try {
    await test.step('full autonomy chosen in chat carries over to the Journey, which never asks', async () => {
      const id = randomUUID()
      await project(id)
      await prisma.environment.create({ data: { targetProjectId: id, baseUrl: site.origin, name: 'Shop' } })
      await page.context().addCookies([{ name: 'appraise-active-project', value: id, url: baseURL! }])
      await page.goto('/conversations/new?project=' + id)
      await dial('Ask at each step').click()
      await expect(page.getByRole('radio', { name: 'Ask at each step' })).toBeChecked()
      await expect(page.getByText(/Allow orders, payments and deletions without asking/)).toBeVisible()
      if (pictures) await page.waitForTimeout(500)
      await picture('1-dial-in-chat')
      await page.getByRole('radio', { name: 'Full autonomy' }).click()
      await page.keyboard.press('Escape')
      await page.getByRole('textbox', { name: 'Message the assistant' }).fill('Test Explore route')
      await page.getByRole('textbox', { name: 'Message the assistant' }).press('Enter')
      await page.getByRole('textbox', { name: 'What do you want to validate?' }).fill(brief)
      await expect(dial('Full autonomy')).toHaveCount(2)
      await picture('2-dial-in-brief')
      await page.getByRole('button', { name: 'Start journey', exact: true }).click()
      await expect(page).toHaveURL(/\/quality-journeys\/qjy_/)
      await expect(page.getByText(/^Criteria approved without asking you\./)).toBeVisible()
      await expect(page.getByText(/^3 scenarios approved without asking you\./)).toBeVisible()
      await expect(page.getByText(/^3 tests started without asking you\./)).toBeVisible({ timeout: 120_000 })
      await passes(id)
      expect([...site.changes].sort()).toEqual(everyChange)
      await page.reload()
      await expect(
        page.getByText('Sent without asking you: POST /api/orders, after the test used “Place order”.'),
      ).toBeVisible()
      await picture('3-full-autonomy-journey')
    })

    await test.step('a Journey can be turned up while it works, one level at a time', async () => {
      const id = randomUUID()
      site.changes.length = 0
      await project(id)
      await prisma.environment.create({ data: { targetProjectId: id, baseUrl: site.origin, name: 'Shop' } })
      await startFromChat(page, baseURL!, id, 'Test Explore route', brief)
      await expect(page.getByRole('button', { name: 'Approve criteria' })).toBeEnabled()

      await choose('Ask at each step', 'Ask before changes')
      const request = page.getByRole('group', { name: /Allow this test to change data on 127\.0\.0\.1/ })
      await expect(request).toBeInViewport({ timeout: 180_000 })
      await picture('4-ask-before-changes')
      expect(site.changes).toEqual([])

      await choose('Ask before changes', 'Full autonomy')
      await passes(id)
      expect([...site.changes].sort()).toEqual(everyChange)
      await expect(request).toHaveCount(0)
      await picture('5-turned-up')
    })
  } finally {
    site.close()
  }
})
