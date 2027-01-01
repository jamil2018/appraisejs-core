import { createServer } from 'node:http'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { prepareSeleniumArtifact } from './selenium'
import { seleniumManagedPolicySource } from './selenium-managed-policy'
import { seleniumMutationActivationSource } from './selenium-mutation-activation'
import { seleniumOwnedHttpsSource } from './selenium-owned-https'
import { seleniumDirectHttpsSource } from './selenium-direct-https'
import { parseSeleniumNativeResult, parseSeleniumNativePolicyEvidence } from './selenium-result'
const exec = promisify(execFile)
const action = { id: 'action', version: '1', definitionHash: 'sha256:' + '1'.repeat(64) }
const step = (stepId: string, operationId: string, inputs: Record<string, string | number | boolean> = {}) => ({
  stepId,
  operationId,
  inputs,
  version: '1' as const,
  action,
})
const go = (route: string) => step('open', 'browser.navigation.goto', { url: route })
const wait = (timeout: number) => step('wait', 'browser.waits.timeout', { timeout })
const cases = [
  {
    caseId: 'read',
    steps: [
      go('/read-page'),
      step('ready', 'browser.synchronization.wait.for.element.text', {
        elementName: '#result',
        expectedText: 'Both read',
      }),
    ],
  },
  {
    caseId: 'changed-expected',
    steps: [
      go('/changed-page'),
      step('wrong', 'browser.assertions.text', { target: '#result', text: 'Expected original' }),
      wait(100),
    ],
  },
  { caseId: 'redirect', steps: [go('/redirect')] },
  { caseId: 'subresource', steps: [go('/subresource'), wait(400)] },
  {
    caseId: 'post',
    steps: [
      go('/post-page'),
      step('click', 'browser.mouse.click', { target: '#send' }),
      wait(500),
      step('result', 'browser.assertions.text', { target: '#result', text: 'Mutation succeeded' }),
    ],
  },
  {
    caseId: 'socket',
    steps: [
      go('/socket-page'),
      wait(800),
      step('result', 'browser.assertions.text', { target: '#result', text: 'Socket opened' }),
    ],
  },
  {
    caseId: 'worker',
    steps: [
      go('/worker-page'),
      wait(2500),
      step('result', 'browser.assertions.text', { target: '#result', text: 'Mutation succeeded' }),
    ],
  },
].map(c => ({ ...c, scenarioRevisionId: 'rev-' + c.caseId, title: c.caseId }))
it.skipIf(!process.env.CHROME_BIN || !process.env.CHROMEDRIVER_PATH)(
  'fences native managed HTTP reads before dispatch, blocks external redirects/subresources, POST, WebSocket and service worker fetches on actual owned servers',
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'selenium-managed-policy-'))
    let externalHits = 0,
      mutationHits = 0,
      upgradeHits = 0,
      getHits = 0,
      headHits = 0,
      workerReadyHits = 0
    const external = createServer((_, response) => {
      externalHits++
      response.end('External fixture must not be reached')
    })
    external.on('upgrade', (_request, socket) => {
      externalHits++
      socket.destroy()
    })
    await new Promise<void>(resolve => external.listen(0, '127.0.0.1', resolve))
    const externalAddress = external.address()
    if (!externalAddress || typeof externalAddress === 'string') throw new Error('No external owned fixture')
    const outside = 'http://127.0.0.1:' + externalAddress.port
    let baseUrl = ''
    const server = createServer((request, response) => {
      const url = request.url
      if (url === '/read') {
        getHits++
        response.end('read')
        return
      }
      if (url === '/head') {
        headHits++
        response.end()
        return
      }
      if (url === '/mutation' || url === '/worker-mutation') {
        mutationHits++
        response.end('unsafe mutation')
        return
      }
      if (url === '/worker-ready') {
        workerReadyHits++
        response.end('worker ready')
        return
      }
      if (url === '/redirect') {
        response.writeHead(302, { Location: outside + '/redirected' }).end()
        return
      }
      if (url === '/fence-sw.js') {
        response.setHeader('Content-Type', 'application/javascript')
        response.end(
          'self.addEventListener("install",()=>self.skipWaiting());self.addEventListener("activate",event=>event.waitUntil(self.clients.claim()));self.addEventListener("message",event=>event.waitUntil(fetch("/worker-ready").then(()=>Promise.allSettled([fetch(' +
            JSON.stringify(outside + '/worker-external') +
            ',{mode:"no-cors"}),fetch("/worker-mutation",{method:"POST"})]))))',
        )
        return
      }
      let content = ''
      if (url === '/read-page')
        content =
          '<script>Promise.all([fetch("/read"),fetch("/head",{method:"HEAD"})]).then(()=>document.getElementById("result").textContent="Both read")</script>'
      if (url === '/subresource') content = '<img src="' + outside + '/image">'
      if (url === '/post-page')
        content =
          "<button id=\"send\" onclick=\"fetch('/mutation',{method:'POST'}).then(()=>result.textContent='Mutation succeeded').catch(()=>{})\">Send</button>"
      if (url === '/socket-page')
        content =
          '<script>try{const socket=new WebSocket(' +
          JSON.stringify(baseUrl.replace('http:', 'ws:') + '/socket') +
          ');socket.onopen=()=>result.textContent="Socket opened"}catch{}</script>'
      if (url === '/worker-page')
        content =
          '<script>navigator.serviceWorker.register("/fence-sw.js").then(()=>navigator.serviceWorker.ready).then(reg=>reg.active.postMessage("go")).catch(()=>{})</script>'
      response.setHeader('Content-Type', 'text/html')
      response.end(
        '<!doctype html><title>Managed native policy fixture</title><div id="result">Initial</div>' + content,
      )
    })
    server.on('upgrade', (_request, socket) => {
      upgradeHits++
      socket.destroy()
    })
    try {
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('No selected owned fixture')
      baseUrl = 'http://127.0.0.1:' + address.port
      const artifact = prepareSeleniumArtifact({ changesData: true, cases })
      expect(artifact.files.find(f => f.path === 'managed-policy.cjs')?.source).toBe(seleniumManagedPolicySource)
      const expectedCases = cases.map(c => ({ caseId: c.caseId, stepIds: c.steps.map(s => s.stepId) }))
      const fileFor = (id: string) => 'tests/' + createHash('sha256').update(id).digest('hex') + '.test.cjs'
      for (const name of ['managed', 'exported']) {
        const cwd = path.join(root, name)
        for (const file of artifact.files) {
          const target = path.join(cwd, file.path)
          await mkdir(path.dirname(target), { recursive: true })
          await writeFile(target, file.source)
        }
        await exec('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd, timeout: 120000 })
        const run = (args: string[], env: Record<string, string>) =>
          exec(process.execPath, args, {
            cwd,
            env: {
              ...process.env,
              APPRAISE_BASE_URL: baseUrl,
              APPRAISE_ALLOW_CHANGES: 'true',
              APPRAISE_NATIVE_POLICY: '',
              APPRAISE_NATIVE_ALLOW_MUTATIONS: '',
              ...env,
            },
            timeout: 120000,
            maxBuffer: 8 * 1024 * 1024,
          }).then(
            ({ stdout, stderr }) => ({ code: 0, stdout, stderr }),
            error => ({ code: error.code, stdout: String(error.stdout), stderr: String(error.stderr) }),
          )
        const readOnlyArgs = artifact.entrypoint
          .slice(1)
          .filter(token => !token.startsWith('tests/') || token === fileFor('read'))
        if (name === 'managed') {
          const initial = await run(readOnlyArgs, { APPRAISE_NATIVE_POLICY: '1' })
          expect(
            initial.code,
            'Read precheck counters ' +
              JSON.stringify({ getHits, headHits, externalHits, mutationHits, upgradeHits }) +
              '\n' +
              initial.stdout +
              '\n' +
              initial.stderr,
          ).toBe(0)
          expect(
            parseSeleniumNativeResult({
              reportText: initial.stdout,
              exitCode: initial.code,
              expectedCases: [expectedCases[0]],
            }).cases[0]?.status,
          ).toBe('passed')
          expect(getHits).toBe(1)
          expect(headHits).toBe(1)
          const result = await run(artifact.entrypoint.slice(1), {
            APPRAISE_NATIVE_POLICY: '1',
          })
          expect(result.code, result.stdout + '\n' + result.stderr).toBe(1)
          const parsed = parseSeleniumNativeResult({ reportText: result.stdout, exitCode: result.code, expectedCases })
          expect(
            parsed.cases[0],
            result.stdout +
              '\n' +
              result.stderr +
              '\n' +
              JSON.stringify({ getHits, headHits, externalHits, mutationHits, upgradeHits, workerReadyHits }),
          ).toMatchObject({ caseId: 'read', status: 'passed' })
          expect(
            parsed.cases.find(c => c.caseId === 'changed-expected'),
            result.stdout + '\n' + result.stderr,
          ).toMatchObject({
            status: 'failed',
            steps: [{ status: 'passed' }, { status: 'failed' }, { status: 'skipped' }],
          })
          for (const c of parsed.cases.slice(2)) {
            expect(c.status, c.caseId + ' ' + JSON.stringify(c) + '\n' + result.stdout + '\n' + result.stderr).toBe(
              'error',
            )
            expect(
              c.steps.some(s => s.error?.includes('Managed native policy denied')),
              c.caseId + ' ' + JSON.stringify(c),
            ).toBe(true)
          }
          const policyProof = parseSeleniumNativePolicyEvidence({
            reportText: result.stdout,
            exitCode: result.code,
            expectedCases,
          })
          expect(policyProof.find(item => item.caseId === 'read')?.policy).toMatchObject({
            scope: 'http-loopback-get-head-v1',
            continuedReadRequests: expect.any(Number),
            proxiedReadAttempts: expect.any(Number),
            unscopedWireDenials: expect.any(Number),
          })
          const changed = policyProof.find(item => item.caseId === 'changed-expected')?.policy
          expect(changed?.continuedReadRequests).toBeGreaterThan(0)
          expect(changed?.proxiedReadAttempts).toBeGreaterThan(0)
          // The existing stock plan requires opening deployment first. Qualify
          // the retained policy's zero-read contract independently with a
          // real fresh WebDriver and no navigation (not a synthetic receipt).
          const localOnly = await run(
            [
              '-e',
              `
            const {Builder}=require('selenium-webdriver')
            const chrome=require('selenium-webdriver/chrome')
            const {createManagedPolicy}=require('./managed-policy.cjs')
            ;(async()=>{
              const options=new chrome.Options().addArguments('--headless=new')
              options.setChromeBinaryPath(process.env.CHROME_BIN)
              const policy=await createManagedPolicy(new URL(process.env.APPRAISE_BASE_URL),options)
              let driver
              try {
                driver=await new Builder().forBrowser('chrome').setChromeOptions(options).setChromeService(new chrome.ServiceBuilder(process.env.CHROMEDRIVER_PATH)).build()
                await policy.attach(driver)
                const proof=await policy.finish()
                await driver.quit()
                driver=undefined
                await policy.check()
                console.log(JSON.stringify(proof))
              } finally {
                try { if(driver)await driver.quit() } finally { await policy.close() }
              }
            })().catch(error=>{console.error(error);process.exitCode=1})
          `,
            ],
            { APPRAISE_NATIVE_POLICY: '1' },
          )
          expect(localOnly.code, localOnly.stdout + '\n' + localOnly.stderr).toBe(0)
          expect(JSON.parse(localOnly.stdout)).toMatchObject({
            continuedReadRequests: 0,
            proxiedReadAttempts: 0,
          })
          expect(
            policyProof
              .filter(item => !['read', 'changed-expected'].includes(item.caseId))
              .every(item => item.policy === null),
          ).toBe(true)
          expect(externalHits).toBe(0)
          expect(mutationHits).toBe(0)
          expect(upgradeHits).toBe(0)
          expect(getHits).toBe(2)
          expect(headHits).toBe(2)
          expect(workerReadyHits).toBeGreaterThanOrEqual(1)
          const invalid = await run(readOnlyArgs, {
            APPRAISE_NATIVE_POLICY: '1',
            APPRAISE_BASE_URL: baseUrl.replace('http:', 'https:'),
          })
          expect(invalid.code, invalid.stdout + invalid.stderr).toBe(1)
          expect(invalid.stdout).toContain('Owned HTTPS relay trust material or transport unavailable')
          const deniedMutationFlag = await run(readOnlyArgs, {
            APPRAISE_NATIVE_POLICY: '1',
            APPRAISE_NATIVE_ALLOW_MUTATIONS: 'true',
          })
          expect(deniedMutationFlag.code, deniedMutationFlag.stdout + deniedMutationFlag.stderr).toBe(1)
          expect(deniedMutationFlag.stdout).toContain('mutation permissions are not yet qualified')
        } else {
          const failed = await run(
            artifact.entrypoint
              .slice(1)
              .filter(token => !token.startsWith('tests/') || token === fileFor('changed-expected')),
            {},
          )
          expect(failed.code, failed.stdout + '\n' + failed.stderr).toBe(1)
          expect(
            parseSeleniumNativeResult({
              reportText: failed.stdout,
              exitCode: failed.code,
              expectedCases: [expectedCases[1]],
            }).cases[0]?.status,
          ).toBe('failed')
          expect(
            parseSeleniumNativePolicyEvidence({
              reportText: failed.stdout,
              exitCode: failed.code,
              expectedCases: [expectedCases[1]],
            }),
          ).toEqual([{ caseId: 'changed-expected', policy: null }])
          const positive = await run(readOnlyArgs, {})
          expect(positive.code, positive.stdout + positive.stderr).toBe(0)
          expect(
            parseSeleniumNativeResult({
              reportText: positive.stdout,
              exitCode: positive.code,
              expectedCases: [expectedCases[0]],
            }).cases[0]?.status,
          ).toBe('passed')
          expect(
            parseSeleniumNativePolicyEvidence({
              reportText: positive.stdout,
              exitCode: positive.code,
              expectedCases: [expectedCases[0]],
            }),
          ).toEqual([{ caseId: 'read', policy: null }])
          expect(externalHits).toBe(0)
          expect(mutationHits).toBe(0)
          expect(upgradeHits).toBe(0)
          expect(getHits).toBe(3)
          expect(headHits).toBe(3)
        }
        for (const file of artifact.files) expect(await readFile(path.join(cwd, file.path), 'utf8')).toBe(file.source)
      }
    } finally {
      server.closeAllConnections()
      external.closeAllConnections()
      await Promise.all([
        new Promise<void>(resolve => server.close(() => resolve())),
        new Promise<void>(resolve => external.close(() => resolve())),
      ])
      await rm(root, { recursive: true, force: true })
    }
  },
  360000,
)

it('survives actual denied CONNECT peer resets without an unhandled worker exception or external dispatch', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'selenium-policy-transport-'))
  try {
    await writeFile(path.join(root, 'managed-policy.cjs'), seleniumManagedPolicySource)
    await writeFile(path.join(root, 'mutation-activation.cjs'), seleniumMutationActivationSource)
    await writeFile(path.join(root, 'owned-https.cjs'), seleniumOwnedHttpsSource)
    await writeFile(path.join(root, 'direct-https.cjs'), seleniumDirectHttpsSource)
    const { stdout, stderr } = await exec(
      process.execPath,
      [
        '-e',
        `
      const net=require('node:net'),http=require('node:http')
      const {createManagedPolicy}=require('./managed-policy.cjs')
      ;(async()=>{
        let hits=0
        const target=http.createServer((req,res)=>{hits++;res.end('unexpected')})
        await new Promise(r=>target.listen(0,'127.0.0.1',r))
        const address=target.address().port
        let proxyArg
        const policy=await createManagedPolicy(new URL('http://127.0.0.1:'+address),{
          enableBidi(){},addArguments(...args){proxyArg=args.find(arg=>arg.startsWith('--proxy-server='))}
        })
        const proxyPort=Number(new URL(proxyArg.split('=')[1]).port)
        try{
          await Promise.all(Array.from({length:64},(_,index)=>new Promise(resolve=>{
            const socket=net.createConnection(proxyPort,'127.0.0.1')
            socket.once('error',()=>{})
            socket.once('close',resolve)
            socket.once('connect',()=>{
              socket.write('CONNECT 127.0.0.1:'+address+' HTTP/1.1\\r\\nHost: 127.0.0.1:'+address+'\\r\\n\\r\\n')
              if(index%2)socket.resetAndDestroy()
              else socket.once('data',()=>socket.resetAndDestroy())
            })
          })))
          await new Promise(r=>setTimeout(r,50))
          if(hits!==0)throw Error('Denied CONNECT reached owned upstream')
          console.log(JSON.stringify({attempts:64,hits}))
        }finally{await policy.close();await new Promise(r=>target.close(r))}
      })().catch(e=>{console.error(e);process.exitCode=1})
    `,
      ],
      {
        cwd: root,
        env: { ...process.env, APPRAISE_NATIVE_POLICY: '1', APPRAISE_NATIVE_ALLOW_MUTATIONS: '' },
        timeout: 10000,
      },
    )
    expect(stderr).toBe('')
    expect(JSON.parse(stdout)).toEqual({ attempts: 64, hits: 0 })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
