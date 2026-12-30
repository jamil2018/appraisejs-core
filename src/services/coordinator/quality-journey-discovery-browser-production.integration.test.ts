import { afterEach, beforeEach, describe, expect, it, onTestFailed, vi } from 'vitest'
import { spawn, type ChildProcess } from 'node:child_process'

vi.mock('node:child_process', async importOriginal => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  return { ...actual, spawn: vi.fn(actual.spawn) }
})
import { access } from 'node:fs/promises'
import {
  armQualityJourneyDiscoveryBrowserHumanReturn,
  assertDiscoveryBrowserReceiptAdmission,
  captureQualityJourneyDiscoveryBrowserReceipt,
  clearQualityJourneyDiscoveryBrowserSessionsForTest,
  confirmQualityJourneyDiscoveryBrowserAccess,
  getQualityJourneyDiscoveryBrowserSession,
  readAnonymousDiscoveryBrowserPreview,
  revokeQualityJourneyDiscoveryBrowserSession,
  startQualityJourneyDiscoveryBrowserSession,
} from './quality-journey-discovery-browser-service'
import { createQualityJourneyDiscoveryBrowserRuntime } from './quality-journey-discovery-browser-runtime'
import { launchDiscoveryBrowserTransport } from './quality-journey-discovery-browser-transport'
import { productionFixtureClient, productionFixtureServers, productionScope } from '@/test/c233-production-fixture'
import { DiscoveryBrowserTestOwner } from '@/test/discovery-browser-test-owner'
import { discoveryBrowserStartupAdmissionMs } from './quality-journey-discovery-browser-startup'

function isOriginalLiveStop(child: ChildProcess | undefined, pid: number, signal: string | number | undefined) {
  return Boolean(
    child?.pid &&
    pid === -child.pid &&
    child.exitCode === null &&
    child.signalCode === null &&
    ['SIGTERM', 'SIGKILL'].includes(String(signal)),
  )
}

type ProtocolEvent = { method: string; params: Record<string, unknown> }

const isPageRequest = (event: ProtocolEvent) =>
  event.method === 'Fetch.requestPaused' && event.params.resourceType !== 'Document'

function requestPath(params: ProtocolEvent['params']) {
  const url = (params.request as { url?: unknown } | undefined)?.url
  return typeof url === 'string' && URL.canParse(url) ? new URL(url).pathname : undefined
}

function redirectPause(params: ProtocolEvent['params']) {
  const { requestId, networkId, responseStatusCode } = params
  if (typeof requestId !== 'string') return
  const path = requestPath(params)
  return {
    requestId,
    ...(typeof networkId === 'string' ? { networkId } : {}),
    ...(typeof responseStatusCode === 'number' ? { responseStatusCode } : {}),
    ...(path ? { path } : {}),
  }
}

// Selected case allowances, not a product SLO or a change to polling/RPC deadlines.
const nativeBodyAllowanceMs = 30_000
const nativeCleanupAllowanceMs = 45_000
const nativeCaseTimeoutMs = discoveryBrowserStartupAdmissionMs + nativeBodyAllowanceMs + nativeCleanupAllowanceMs
let caseOwner: DiscoveryBrowserTestOwner
beforeEach(() => {
  caseOwner = new DiscoveryBrowserTestOwner()
})
afterEach(async () => {
  const owner = caseOwner
  owner.abort()
  await clearQualityJourneyDiscoveryBrowserSessionsForTest()
  await owner.drain(nativeCleanupAllowanceMs)
}, 50_000)

describe('owned discovery browser transport', { timeout: nativeCaseTimeoutMs }, () => {
  it('releases its process and profile after pipe loss before runtime registration', async () => {
    const owner = caseOwner
    const transport = await owner.acquire(signal => launchDiscoveryBrowserTransport(true, { signal }))
    const profileDirectory = transport.profileDirectory
    transport.breakPipe()
    await expect
      .poll(async () =>
        access(profileDirectory).then(
          () => false,
          () => true,
        ),
      )
      .toBe(true)
    expect(transport.isConnected()).toBe(false)
  })
})

async function fixture(
  headless: boolean,
  configure?: (servers: Awaited<ReturnType<typeof productionFixtureServers>>) => void,
  delayWebSocketObservation = false,
  anonymous = false,
  requestBeforeCommit = false,
) {
  const owner = caseOwner
  const startedAt = performance.now()
  const phases: Array<{ phase: string; elapsedMs: number }> = []
  const mark = (phase: string) => phases.push({ phase, elapsedMs: Math.round(performance.now() - startedAt) })
  const trace: string[] = []
  let browserIdentity: { product: string; revision: string; protocolVersion: string } | undefined
  onTestFailed(() => {
    console.error(
      'Discovery browser fixture phases',
      JSON.stringify({ headless, phases, startup: owner.diagnostic(), protocol: trace.slice(-24) }),
    )
  })
  mark('servers:start')
  const servers = await owner.acquire(() => productionFixtureServers())
  mark('servers:ready')
  configure?.(servers)
  const client = productionFixtureClient(servers.targetOrigin, anonymous ? null : servers.policy)
  let transport!: Awaited<ReturnType<typeof launchDiscoveryBrowserTransport>>
  let seedSession = ''
  const targetTypes: string[] = []
  const attachmentPauses: boolean[] = []
  onTestFailed(() => {
    console.error(
      'Discovery browser worker observations',
      JSON.stringify({
        headless,
        browserIdentity,
        requestPaths: servers.hits.map(hit => hit.path).slice(-24),
        targetTypes: targetTypes.slice(-24),
        attachmentPauses: attachmentPauses.slice(-24),
      }),
    )
  })
  const redirectPauses: Array<{ requestId: string; networkId?: string; responseStatusCode?: number; path?: string }> =
    []
  let holdRedirectContinuations = false
  const pendingRedirectContinuations: Array<() => void> = []
  const runtime = createQualityJourneyDiscoveryBrowserRuntime({
    headless,
    transportFactory: async () => {
      mark('transport:start')
      transport = await owner.acquire(signal => launchDiscoveryBrowserTransport(headless, { signal }))
      mark('transport:spawned')
      // Disposable fixture certificates only; never configured by the production default.
      await transport.send('Security.setIgnoreCertificateErrors', { ignore: true })
      const version = await transport.send<{ product: string; revision: string; protocolVersion: string }>(
        'Browser.getVersion',
      )
      browserIdentity = {
        product: version.product,
        revision: version.revision,
        protocolVersion: version.protocolVersion,
      }
      mark('transport:cdp-ready')
      return {
        ...transport,
        async send<T>(method: string, params?: object, sessionId?: string): Promise<T> {
          trace.push(method)
          try {
            if (method === 'Fetch.continueResponse' && holdRedirectContinuations)
              await new Promise<void>(resolve => pendingRedirectContinuations.push(resolve))
            const result = await transport.send<T>(method, params, sessionId)
            if (method === 'Page.getFrameTree') {
              const walk = (tree: { frame: { url: string; securityOrigin?: string }; childFrames?: unknown[] }) => {
                const origin = tree.frame.securityOrigin
                trace.push(
                  `frame-origin:${origin === servers.targetOrigin ? 'target' : origin === servers.idpOrigin ? 'idp' : origin === '' ? 'empty' : origin === undefined ? 'missing' : 'opaque-or-other'}`,
                )
                for (const child of tree.childFrames ?? []) walk(child as typeof tree)
              }
              walk((result as { frameTree: Parameters<typeof walk>[0] }).frameTree)
            }
            return result
          } catch (error) {
            trace.push(`FAILED:${method}`)
            throw error
          }
        },
        events(handler) {
          const held: Parameters<typeof handler>[0][] = []
          let heldRequest = false
          transport.events(event => {
            if (
              [
                'Target.attachedToTarget',
                'Target.detachedFromTarget',
                'Fetch.requestPaused',
                'Page.frameNavigated',
              ].includes(event.method)
            )
              trace.push(event.method)
            if (event.method === 'Fetch.requestPaused') {
              const pause = redirectPause(event.params)
              if (pause) redirectPauses.push(pause)
            }
            if (event.method === 'Target.attachedToTarget') {
              targetTypes.push(String((event.params.targetInfo as { type: string }).type))
              attachmentPauses.push(event.params.waitingForDebugger === true)
              if (!seedSession) seedSession = String(event.params.sessionId)
            }
            // The page's request already came first, so there is nothing left to wait for.
            if (!held.length && isPageRequest(event)) requestBeforeCommit = false
            if (
              delayWebSocketObservation &&
              (event.method === 'Network.webSocketCreated' || event.method === 'Runtime.bindingCalled')
            ) {
              const timer = setTimeout(() => handler(event), 300)
              owner.clearTimerOnCleanup(timer)
            } else if (requestBeforeCommit && (held.length || event.method === 'Page.frameNavigated')) {
              // A busy machine can report the page's first request before its navigation. Everything else keeps its order.
              if (heldRequest || event.method !== 'Fetch.requestPaused') return void held.push(event)
              heldRequest = true
              handler(event)
              const timer = setTimeout(() => {
                requestBeforeCommit = false
                for (const item of held) handler(item)
              }, 50)
              owner.clearTimerOnCleanup(timer)
            } else handler(event)
          })
        },
      }
    },
  })
  const session = await startQualityJourneyDiscoveryBrowserSession(
    {
      ...productionScope,
      workItemId: 'work-1',
      environmentId: 'environment-1',
      routeId: '/checkout',
      ...(anonymous ? { accessMode: 'ANONYMOUS' } : { accessMode: 'AUTHENTICATED_INTENT', authFlowId: 'test-login' }),
    },
    client as never,
    runtime,
  ).catch(error => {
    throw new Error(`Fixture startup failed: ${trace.join(', ')}`, { cause: error })
  })
  mark('session:ready')
  const identity = { ...productionScope, sessionId: session.id }
  const evaluate = async (expression: string) => {
    mark('evaluate:start')
    const result = await transport.send<{ result: { value?: unknown } }>(
      'Runtime.evaluate',
      {
        expression,
        awaitPromise: true,
        returnByValue: true,
      },
      seedSession,
    )
    mark('evaluate:ready')
    return result.result.value
  }
  const navigate = async (url: string) => {
    await transport.send('Page.navigate', { url }, seedSession)
    await expect.poll(() => evaluate('location.href')).toBe(url)
  }
  return {
    servers,
    client,
    session,
    identity,
    evaluate,
    navigate,
    transport,
    targetTypes,
    attachmentPauses,
    redirectPauses,
    holdRedirectContinuations: () => {
      holdRedirectContinuations = true
    },
    releaseRedirectContinuations: () => {
      holdRedirectContinuations = false
      for (const release of pendingRedirectContinuations.splice(0)) release()
    },
    trace,
  }
}

it(
  'waits for anonymous images, versioned scripts and API data before preview and control capture',
  async () => {
    const f = await fixture(
      true,
      servers =>
        servers.setHtml(
          `<link rel="stylesheet" href="/cache.css"><link rel="stylesheet" href="/_next/static/chunks/page.css">
          <script src="/_next/static/chunks/page.js?v=42"></script>
          <img src="/_next/image?url=%2Fcover&w=640&q=75">
          <script>fetch('/api/items?q=books').then(r => r.json()).then(data => {
            if (data.ready && window.pageReady && document.images[0].naturalWidth === 42)
              document.body.innerHTML += '<input type="password"><header><input placeholder="Search..."></header>'
          })</script>`,
        ),
      false,
      true,
    )
    expect(f.trace).toContain('Page.captureScreenshot')
    expect(await f.evaluate('window.pageReady')).toBe(true)
    expect(await f.evaluate('getComputedStyle(document.body).color')).toBe('rgb(1, 2, 3)')
    const preview = readAnonymousDiscoveryBrowserPreview(productionScope)
    expect(preview).toMatchObject({ blocked: 0, unavailable: 0, stillLoading: false })
    const image = preview?.image
    expect(image?.length).toBeGreaterThan(100)
    expect(image?.length).toBeLessThanOrEqual(256_000)
    expect(Buffer.from(image ?? '', 'base64').subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]))
    const captured = await captureQualityJourneyDiscoveryBrowserReceipt(
      { ...f.identity, snapshotId: 'anonymous-public-form' },
      f.client as never,
      { automaticAnonymous: true },
    )
    expect(captured.receipt.accessOutcome).toBe('ACTIVE')
    expect(captured.receipt.observationFacts).toContain('The page header has a visible search field.')
    expect(captured.receipt.observationFacts).toEqual(expect.arrayContaining([expect.stringMatching(/password/i)]))
    expect(f.servers.hits.map(hit => hit.path)).toEqual(
      expect.arrayContaining(['/cache.css', '/api/items?q=books', '/_next/image?url=%2Fcover&w=640&q=75']),
    )
    expect(readAnonymousDiscoveryBrowserPreview({ ...productionScope, targetProjectId: 'another-project' })).toBeNull()
    expect(
      readAnonymousDiscoveryBrowserPreview({ ...productionScope, discoveryRevisionId: 'another-revision' }),
    ).toBeNull()
  },
  nativeCaseTimeoutMs,
)

it(
  'loads an allowed image that the page requests before its navigation is reported',
  async () => {
    const f = await fixture(true, servers => servers.setHtml('<img src="/image-independent">'), false, true, true)
    expect(readAnonymousDiscoveryBrowserPreview(productionScope)).toMatchObject({ blocked: 0 })
    expect(f.servers.hits.map(hit => hit.path)).toEqual(['/checkout', '/image-independent'])
  },
  nativeCaseTimeoutMs,
)

it(
  'reports real denials and site errors without sending writes or following resource redirects',
  async () => {
    const f = await fixture(
      true,
      servers =>
        servers.setHtml(
          `<img src="/image-redirect-a"><img src="${servers.idpOrigin}/cross-origin">
    <script>
      fetch('/write', {method:'POST'}).catch(() => {})
      const xhr = new XMLHttpRequest()
      xhr.open('GET', '/unavailable')
      xhr.send()
    </script>`,
        ),
      false,
      true,
    )
    expect(readAnonymousDiscoveryBrowserPreview(productionScope)).toMatchObject({ blocked: 3, unavailable: 1 })
    expect(f.servers.hits.map(hit => hit.path).sort()).toEqual(['/checkout', '/image-redirect-a', '/unavailable'])
  },
  nativeCaseTimeoutMs,
)

it(
  'uses a bounded partial preview when a read remains pending',
  async () => {
    const f = await fixture(
      true,
      servers => {
        servers.hold()
        servers.setHtml('<h1>Results</h1><script>fetch("/slow")</script>')
      },
      false,
      true,
    )
    try {
      expect(f.servers.hits.map(hit => hit.path)).toContain('/slow')
      expect(readAnonymousDiscoveryBrowserPreview(productionScope)).toMatchObject({
        blocked: 0,
        unavailable: 0,
        stillLoading: true,
      })
    } finally {
      f.servers.release()
    }
  },
  nativeCaseTimeoutMs,
)

describe.each([true, false])(
  'production discovery CDP adapter (headless=%s)',
  { timeout: nativeCaseTimeoutMs },
  headless => {
    // Delays POSIX signal delivery. A Windows job stops synchronously and has no signal to delay.
    it.skipIf(process.platform === 'win32')(
      'retains the paused worker barrier until its owned group stops under delayed signal delivery',
      async () => {
        const actual = await vi.importActual<typeof import('node:child_process')>('node:child_process')
        let ownedChild: ChildProcess | undefined
        const originalKill = process.kill.bind(process)
        const pendingStops: Array<Promise<void>> = []
        let armed = false
        let delayedSignals = 0
        let stopHeld = false
        let stopDelivered = false
        let deliveryError: unknown
        vi.mocked(spawn).mockImplementation((command, args, options) => {
          const child = actual.spawn(command, args, options)
          const stdio = options?.stdio
          if (options?.detached && Array.isArray(stdio) && stdio[3] === 'pipe' && stdio[4] === 'pipe')
            ownedChild = child
          return child
        })
        const killSpy = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
          if (armed && isOriginalLiveStop(ownedChild, pid, signal)) {
            if (stopHeld) return true
            if (stopDelivered) return originalKill(pid, signal)
            stopHeld = true
            const stoppingChild = ownedChild!
            delayedSignals++
            pendingStops.push(
              new Promise<void>(resolve => {
                setTimeout(() => {
                  try {
                    if (stoppingChild.exitCode === null && stoppingChild.signalCode === null)
                      originalKill(-stoppingChild.pid!, signal)
                  } catch (error) {
                    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') deliveryError = error
                  } finally {
                    stopHeld = false
                    stopDelivered = true
                    resolve()
                  }
                }, 200)
              }),
            )
            return true
          }
          return originalKill(pid, signal)
        })
        try {
          const f = await fixture(headless)
          expect(ownedChild?.pid).toEqual(expect.any(Number))
          await f.navigate(`${f.servers.idpOrigin}/login`)
          armed = true
          await f
            .evaluate(
              `setTimeout(() => new Worker(URL.createObjectURL(new Blob(['fetch("${f.servers.idpOrigin}/secure")'], {type:'application/javascript'}))), 0); true`,
            )
            .catch(() => undefined)
          await expect.poll(() => delayedSignals).toBeGreaterThan(0)
          await Promise.all(pendingStops)
          await f.transport.close()
          expect(deliveryError).toBeUndefined()
          expect(f.servers.hits.some(hit => ['/secure', '/denied'].includes(hit.path))).toBe(false)
          expect(f.targetTypes).toContain('worker')
          expect(f.attachmentPauses.every(Boolean)).toBe(true)
          expect(f.trace.filter(command => command === 'Runtime.runIfWaitingForDebugger')).toHaveLength(1)
        } finally {
          armed = false
          await Promise.all(pendingStops)
          killSpy.mockRestore()
          vi.mocked(spawn).mockImplementation(actual.spawn)
        }
      },
      nativeCaseTimeoutMs,
    )

    it('does not close on a real conditional 304 subresource response', async () => {
      const f = await fixture(headless)
      expect(await f.evaluate('fetch("/cache.css").then(response => response.text())')).toBe(
        'body { color: rgb(1, 2, 3) }',
      )
      await f.evaluate(
        'fetch("/cache.css", { headers: { "If-None-Match": "\\"synthetic-cache\\"" } }).then(response => response.status).catch(() => 0)',
      )
      await expect
        .poll(() => f.redirectPauses.some(pause => pause.path === '/cache.css' && pause.responseStatusCode === 304))
        .toBe(true)
      expect((await getQualityJourneyDiscoveryBrowserSession(f.identity)).state).toBe('ACTIVE')
    })

    it.each(['plain', 'gzip', 'chunked'] as const)(
      'preserves %s document bytes, original CSP and duplicate cookies without body collection',
      async encoding => {
        const f = await fixture(headless, servers => {
          servers.setHtml('<h1>Synthetic Ω canary</h1><script>window.mustRemainBlocked=true</script>')
          servers.setDocumentTransport(encoding, "script-src 'none'")
        })
        expect(await f.evaluate('document.querySelector("h1").textContent')).toBe('Synthetic Ω canary')
        expect(await f.evaluate('window.mustRemainBlocked === undefined')).toBe(true)
        await f.evaluate('fetch("/checkout").then(response => response.text()).then(() => true)')
        const latest = f.servers.hits.at(-1)!
        expect(latest.cookie).toContain('doc-one=1')
        expect(latest.cookie).toContain('doc-two=2')
        expect(f.trace).not.toContain('Fetch.getResponseBody')
        expect(f.trace).not.toContain('Fetch.takeResponseBodyAsStream')
      },
    )

    it.each([301, 302, 303, 307, 308])(
      'preserves native %s transit with canonical policy and synthetic cookies/body',
      async status => {
        const f = await fixture(headless)
        f.servers.setRedirect(status)
        await f.navigate(`${f.servers.idpOrigin}/login`)
        await f.evaluate(`const form=document.createElement('form'); form.method='POST'; form.action='/login';
      const input=document.createElement('input'); input.name='synthetic'; input.value='known-value';
      form.append(input); document.body.append(form); form.submit(); true`)
        await expect.poll(() => f.servers.hits.some(hit => hit.path === '/secure')).toBe(true)
        const secure = f.servers.hits.find(hit => hit.path === '/secure')!
        expect(secure.method).toBe(status <= 303 ? 'GET' : 'POST')
        expect(secure.body).toBe(status <= 303 ? '' : 'synthetic=known-value')
        expect(secure.cookie).toContain('synthetic=adapter')
        await expect.poll(() => f.evaluate('location.pathname')).toBe('/secure')
        expect((await getQualityJourneyDiscoveryBrowserSession(f.identity)).state).toBe('ACTIVE')
      },
    )

    it('correlates overlapping synthetic image redirects by stable network identity', async () => {
      const f = await fixture(headless)
      f.holdRedirectContinuations()
      try {
        await f.evaluate(
          `for (const path of ['/image-redirect-a', '/image-redirect-b', '/image-independent']) { const image=document.createElement('img'); image.src=path; document.body.append(image); } true`,
        )
        await expect.poll(() => f.servers.hits.filter(hit => hit.path.startsWith('/image-redirect-')).length).toBe(2)
        await expect.poll(() => f.redirectPauses.filter(pause => pause.responseStatusCode === 302).length).toBe(2)
        const redirectedResponses = f.redirectPauses.filter(pause => pause.responseStatusCode === 302)
        expect(new Set(redirectedResponses.map(pause => pause.networkId))).toHaveLength(2)
        for (const response of redirectedResponses) {
          expect(response.networkId).toEqual(expect.any(String))
          expect(
            f.redirectPauses.find(
              pause => pause.requestId === response.requestId && pause.responseStatusCode === undefined,
            )?.networkId,
          ).toBe(response.networkId)
        }
        await expect.poll(() => f.redirectPauses.some(pause => pause.path === '/image-independent')).toBe(true)
        expect(f.servers.hits.some(hit => hit.path.startsWith('/image-final-'))).toBe(false)
      } finally {
        f.releaseRedirectContinuations()
      }
      await expect.poll(() => f.servers.hits.filter(hit => hit.path.startsWith('/image-final-')).length).toBe(2)
      expect((await getQualityJourneyDiscoveryBrowserSession(f.identity)).state).toBe('ACTIVE')
    })

    it('denies a forbidden redirect hop before contact', async () => {
      const f = await fixture(headless)
      f.servers.setRedirect(303, true)
      await f.navigate(`${f.servers.idpOrigin}/login`)
      await f
        .evaluate(
          `const form=document.createElement('form'); form.method='POST'; form.action='/login';
      document.body.append(form); form.submit(); true`,
        )
        .catch(() => undefined)
      await expect
        .poll(async () => (await getQualityJourneyDiscoveryBrowserSession(f.identity)).state)
        .not.toBe('ACTIVE')
      expect(f.servers.hits.some(hit => hit.path === '/secure')).toBe(true)
      expect(f.servers.hits.some(hit => hit.path === '/denied')).toBe(false)
    })

    it('retains explicit human return, frozen policy freshness and bounded receipt content', async () => {
      const f = await fixture(headless)
      await f.navigate(`${f.servers.idpOrigin}/login`)
      await expect(confirmQualityJourneyDiscoveryBrowserAccess(f.identity, f.client as never)).rejects.toThrow()
      const armed = await armQualityJourneyDiscoveryBrowserHumanReturn(f.identity, f.client as never)
      await f.navigate(armed.returnUrl)
      await expect
        .poll(async () => {
          try {
            return (await confirmQualityJourneyDiscoveryBrowserAccess(f.identity, f.client as never)).state
          } catch {
            return 'WAITING'
          }
        })
        .toBe('ACCESS_CONFIRMED')
      const captured = await captureQualityJourneyDiscoveryBrowserReceipt(
        { ...f.identity, snapshotId: 'snapshot-1' },
        f.client as never,
      )
      expect(captured.receipt.humanReturn?.targetUrlHash).toBeDefined()
      expect(JSON.stringify(captured)).not.toContain(f.servers.idpOrigin)
      await expect(
        assertDiscoveryBrowserReceiptAdmission(
          {
            cycleId: 'cycle-1',
            evidenceReceipts: [{ artifactId: captured.artifactId, contentHash: captured.contentHash }],
            targetSnapshot: { snapshotId: 'snapshot-1' },
            observations: [
              {
                snapshotId: 'snapshot-1',
                routeId: '/checkout',
                environmentId: 'environment-1',
                fact: captured.receipt.observationFacts[0],
                evidenceReceiptIds: [captured.artifactId],
              },
            ],
          },
          {
            id: 'revision-1',
            journeyId: 'journey-1',
            targetProjectId: 'target-1',
            cycleId: 'cycle-1',
            scoutWorkItemId: 'work-1',
          },
          f.client as never,
        ),
      ).resolves.toBeUndefined()
      f.client.environmentScope.scopeVersion++
      await expect(
        captureQualityJourneyDiscoveryBrowserReceipt({ ...f.identity, snapshotId: 'snapshot-2' }, f.client as never),
      ).rejects.toThrow()
      expect(f.client.artifacts.size).toBe(1)
    })

    it.each(['window', 'link', 'form'])('denies %s popup before its first request', async kind => {
      const f = await fixture(headless)
      const url = JSON.stringify(`${f.servers.idpOrigin}/denied`)
      const script =
        kind === 'window'
          ? `window.open(${url}); true`
          : kind === 'link'
            ? `const a=document.createElement('a'); a.href=${url}; a.target='_blank'; document.body.append(a); a.click(); true`
            : `const form=document.createElement('form'); form.action=${url}; form.target='_blank'; document.body.append(form); form.submit(); true`
      await f.evaluate(script).catch(() => undefined)
      await expect
        .poll(async () => (await getQualityJourneyDiscoveryBrowserSession(f.identity)).state)
        .not.toBe('ACTIVE')
      expect(f.servers.hits.some(hit => hit.path.startsWith('/denied'))).toBe(false)
    })

    it('blocks service-worker registration before fetching the worker script', async () => {
      const f = await fixture(headless)
      await f.navigate(`${f.servers.idpOrigin}/login`)
      expect(
        await f.evaluate(`navigator.serviceWorker.register('/worker.js').then(()=>'registered', ()=>'blocked')`),
      ).toBe('blocked')
      expect(
        f.servers.hits.some(hit => ['/worker.js', '/denied'].includes(hit.path)),
        f.trace.join(', '),
      ).toBe(false)
      expect((await getQualityJourneyDiscoveryBrowserSession(f.identity)).state).toBe('ACTIVE')
    })

    it.each(['direct', 'prototype', 'reflect', 'bound', 'binding', 'blank-frame', 'srcdoc', 'nested-frame'])(
      'blocks %s WebSocket attempts without relying on fast revocation',
      async vector => {
        const f = await fixture(headless, undefined, true)
        await f.navigate(`${f.servers.idpOrigin}/login`)
        const url = JSON.stringify(f.servers.idpOrigin.replace('https:', 'wss:') + '/socket')
        const scripts: Record<string, string> = {
          direct: `new WebSocket(${url})`,
          prototype: `new WebSocket.prototype.constructor(${url})`,
          reflect: `Reflect.construct(WebSocket, [${url}])`,
          bound: `const Alias=WebSocket.bind(null,${url}); new Alias()`,
          binding: `globalThis.__appraiseDiscoveryWebSocketDenied=()=>{}; new WebSocket(${url})`,
          'blank-frame': `const frame=document.createElement('iframe'); document.body.append(frame); new frame.contentWindow.WebSocket(${url})`,
          srcdoc: `const frame=document.createElement('iframe'); frame.srcdoc=${JSON.stringify(`<script>new WebSocket(${url})</script>`)}; document.body.append(frame)`,
          'nested-frame': `const a=document.createElement('iframe'); document.body.append(a); const b=a.contentDocument.createElement('iframe'); a.contentDocument.body.append(b); new b.contentWindow.WebSocket(${url})`,
        }
        await f.evaluate(`setTimeout(() => {${scripts[vector]}}, 0); true`).catch(() => undefined)
        await expect
          .poll(async () => (await getQualityJourneyDiscoveryBrowserSession(f.identity)).state)
          .not.toBe('ACTIVE')
        expect(f.servers.upgrades()).toBe(0)
      },
    )

    it.each(['classic', 'module', 'shared', 'service', 'blob', 'data'])(
      'rejects %s worker execution even when its first network effect is policy-allowed',
      async kind => {
        const f = await fixture(headless)
        await f.navigate(`${f.servers.idpOrigin}/login`)
        const scripts: Record<string, string> = {
          classic: `new Worker.prototype.constructor('/worker.js')`,
          module: `new Worker.prototype.constructor('/worker.js', {type:'module'})`,
          shared: `new SharedWorker('/worker.js')`,
          service: `ServiceWorkerContainer.prototype.register.call(navigator.serviceWorker, '/worker.js').catch(()=>{})`,
          blob: `new Worker.prototype.constructor(URL.createObjectURL(new Blob(['fetch("${f.servers.idpOrigin}/secure")'], {type:'application/javascript'})))`,
          data: `new Worker.prototype.constructor('data:text/javascript,fetch(${JSON.stringify(f.servers.idpOrigin + '/secure')})')`,
        }
        await f.evaluate(`setTimeout(() => {${scripts[kind]}}, 0); true`).catch(() => undefined)
        await expect
          .poll(async () => (await getQualityJourneyDiscoveryBrowserSession(f.identity)).state)
          .not.toBe('ACTIVE')
        expect(
          f.servers.hits.some(hit => ['/secure', '/denied'].includes(hit.path)),
          f.trace.join(', '),
        ).toBe(false)
        expect(f.servers.hits.filter(hit => hit.path === '/worker.js').length).toBeLessThanOrEqual(1)
        expect(f.targetTypes).toContain(
          kind === 'shared' ? 'shared_worker' : kind === 'service' ? 'service_worker' : 'worker',
        )
        expect(f.attachmentPauses.every(Boolean)).toBe(true)
        expect(f.trace.filter(command => command === 'Runtime.runIfWaitingForDebugger')).toHaveLength(1)
        await f.transport.close()
        await expect(access(f.transport.profileDirectory)).rejects.toThrow()
      },
      nativeCaseTimeoutMs,
    )

    it.each(['classic', 'shared', 'service'])('denies an unauthorized %s worker script before contact', async kind => {
      const f = await fixture(headless)
      await f.navigate(`${f.servers.idpOrigin}/login`)
      const script =
        kind === 'classic'
          ? `new Worker.prototype.constructor('/denied')`
          : kind === 'shared'
            ? `new SharedWorker('/denied')`
            : `ServiceWorkerContainer.prototype.register.call(navigator.serviceWorker, '/denied').catch(()=>{})`
      await f.evaluate(`setTimeout(()=>{${script}},0); true`).catch(() => undefined)
      await new Promise(resolve => setTimeout(resolve, 200))
      expect(f.servers.hits.some(hit => hit.path === '/denied')).toBe(false)
    })

    it('fences a paused response on revocation and rejects later receipt capture', async () => {
      const f = await fixture(headless)
      await f.navigate(`${f.servers.idpOrigin}/login`)
      f.servers.hold()
      await f.evaluate(`location.href='/slow'; true`).catch(() => undefined)
      await expect.poll(() => f.servers.hits.some(hit => hit.path === '/slow')).toBe(true)
      await revokeQualityJourneyDiscoveryBrowserSession(f.identity)
      f.servers.release()
      expect((await getQualityJourneyDiscoveryBrowserSession(f.identity)).state).toBe('REVOKED')
      await expect(
        captureQualityJourneyDiscoveryBrowserReceipt({ ...f.identity, snapshotId: 'late' }, f.client as never),
      ).rejects.toThrow()
    })

    it('contains same-process subframe requests using their committed source origin', async () => {
      const f = await fixture(headless)
      await f.evaluate(
        `const frame=document.createElement('iframe'); frame.src='/checkout'; document.body.append(frame); true`,
      )
      await expect
        .poll(() => f.evaluate('document.querySelector("iframe")?.contentDocument?.querySelector("h1")?.textContent'))
        .toBe('Checkout')
      const before = f.servers.hits.length
      await f.evaluate(
        `document.querySelector('iframe').contentWindow.fetch(${JSON.stringify(f.servers.idpOrigin + '/secure')}).catch(()=>{}); true`,
      )
      await new Promise(resolve => setTimeout(resolve, 150))
      expect(f.servers.hits.slice(before).some(hit => hit.path === '/secure')).toBe(false)
      expect(f.targetTypes).toEqual(['page'])
      expect((await getQualityJourneyDiscoveryBrowserSession(f.identity)).state).toBe('ACTIVE')
    })

    it('guards cross-origin OOPIF traffic without granting main-frame return authority', async () => {
      const f = await fixture(headless)
      f.servers.setProviderHtml(
        '<h1>Provider frame</h1><script>if(location.pathname==="/login") fetch("/secure")</script>',
      )
      await f.evaluate(
        `const frame=document.createElement('iframe'); frame.src='/checkout'; document.body.append(frame); true`,
      )
      await expect
        .poll(() => f.evaluate('document.querySelector("iframe")?.contentDocument?.querySelector("h1")?.textContent'))
        .toBe('Checkout')
      await f.evaluate(`document.querySelector('iframe').src=${JSON.stringify(f.servers.idpOrigin + '/login')}; true`)
      await expect
        .poll(() => f.servers.hits.some(hit => hit.path === '/secure'))
        .toBe(true)
        .catch(error => {
          throw new Error(
            `OOPIF trace: ${f.trace.join(', ')}; types:${f.targetTypes}; paths:${f.servers.hits.map(hit => hit.path)}`,
            { cause: error },
          )
        })
      if (!headless) expect(f.targetTypes).toContain('iframe')
      expect(await f.evaluate('location.href')).toBe(`${f.servers.targetOrigin}/checkout`)
      await expect(armQualityJourneyDiscoveryBrowserHumanReturn(f.identity, f.client as never)).rejects.toThrow()
      await expect(confirmQualityJourneyDiscoveryBrowserAccess(f.identity, f.client as never)).rejects.toThrow()
    })

    it.each(['sandbox', 'data', 'unknown'])('denies IdP contact from an opaque or provisional %s child', async kind => {
      const f = await fixture(headless)
      const destination = `${f.servers.idpOrigin}/login`
      const script =
        kind === 'data'
          ? `const frame=document.createElement('iframe'); frame.src=${JSON.stringify('data:text/html,<script>location=' + JSON.stringify(destination) + '</script>')}; document.body.append(frame); true`
          : `const frame=document.createElement('iframe'); ${kind === 'sandbox' ? "frame.sandbox='allow-scripts';" : ''} frame.src=${JSON.stringify(destination)}; document.body.append(frame); true`
      await f.evaluate(script).catch(() => undefined)
      await new Promise(resolve => setTimeout(resolve, 150))
      expect(f.servers.hits.some(hit => hit.path === '/login')).toBe(false)
      await expect(confirmQualityJourneyDiscoveryBrowserAccess(f.identity, f.client as never)).rejects.toThrow()
    })

    it('denies downloads and removes the owned profile on terminal closure', async () => {
      const f = await fixture(headless)
      await f.navigate(`${f.servers.idpOrigin}/login`)
      await f.evaluate(`location.href='/download'; true`).catch(() => undefined)
      await expect
        .poll(async () => (await getQualityJourneyDiscoveryBrowserSession(f.identity)).state)
        .not.toBe('ACTIVE')
      await f.transport.close()
      await expect(access(f.transport.profileDirectory)).rejects.toThrow()
      expect(f.servers.hits.some(hit => hit.path === '/download')).toBe(true)
    })

    it('closes on pipe loss with an in-flight response and rejects stale capture', async () => {
      const f = await fixture(headless)
      await f.navigate(`${f.servers.idpOrigin}/login`)
      f.servers.hold()
      await f.evaluate(`location.href='/slow'; true`).catch(() => undefined)
      await expect.poll(() => f.servers.hits.some(hit => hit.path === '/slow')).toBe(true)
      f.transport.breakPipe()
      await expect
        .poll(async () => (await getQualityJourneyDiscoveryBrowserSession(f.identity)).state)
        .not.toBe('ACTIVE')
      f.servers.release()
      await f.transport.close()
      await expect(access(f.transport.profileDirectory)).rejects.toThrow()
      await expect(
        captureQualityJourneyDiscoveryBrowserReceipt({ ...f.identity, snapshotId: 'lost' }, f.client as never),
      ).rejects.toThrow()
    })
  },
)
