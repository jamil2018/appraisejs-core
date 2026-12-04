import { execFile } from 'node:child_process'
import { createServer, type ServerResponse } from 'node:http'
import { promisify } from 'node:util'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import { executeBrowserOperation } from '../../../packages/cucumber-runtime/src/operations/browser-handlers'

const exec = promisify(execFile)

it.skipIf(process.env.APPRAISE_NATIVE_PARITY !== '1')(
  'canonical goto settles the same-origin receipt while normal WebDriver get waits for its image',
  async () => {
    const pending = new Map<string, ServerResponse>()
    let notifySeleniumImage!: () => void
    const seleniumImageRequested = new Promise<void>(resolve => {
      notifySeleniumImage = resolve
    })
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      const runner = url.searchParams.get('runner') ?? ''
      if (url.pathname === '/payment') {
        res.writeHead(302, { location: '/receipt?runner=' + runner }).end()
      } else if (url.pathname === '/receipt') {
        res
          .writeHead(200, { 'content-type': 'text/html' })
          .end(`<!doctype html><title>Receipt</title><img src="/held.png?runner=${runner}">`)
      } else if (url.pathname === '/held.png') {
        pending.set(runner, res)
        if (runner === 'selenium') notifySeleniumImage()
      } else {
        res.writeHead(404).end()
      }
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('Missing loopback address')
    const origin = 'http://127.0.0.1:' + address.port
    const browser = await chromium.launch({
      executablePath: process.env.CHROME_BIN,
      chromiumSandbox: process.env.APPRAISE_QA_NO_SANDBOX !== '1',
    })
    let seleniumFinished = false
    const selenium = exec(
      process.execPath,
      [
        '-e',
        `const {Builder} = require('selenium-webdriver');
         const {Options, ServiceBuilder} = require('selenium-webdriver/chrome');
         (async () => {
           const options = new Options().addArguments('--headless=new');
           if (process.env.APPRAISE_QA_NO_SANDBOX === '1') options.addArguments('--no-sandbox');
           if (process.env.CHROME_BIN) options.setChromeBinaryPath(process.env.CHROME_BIN);
           const builder = new Builder().forBrowser('chrome').setChromeOptions(options);
           if (process.env.CHROMEDRIVER_PATH) builder.setChromeService(new ServiceBuilder(process.env.CHROMEDRIVER_PATH));
           const driver = await builder.build();
           try {
             await driver.get(process.argv[1]);
             console.log(await driver.getTitle());
           } finally { await driver.quit() }
         })().catch(error => { console.error(error); process.exitCode = 1 });`,
        origin + '/payment?runner=selenium',
      ],
      { timeout: 20000 },
    ).then(
      result => {
        seleniumFinished = true
        return result
      },
      error => {
        seleniumFinished = true
        return error as Error
      },
    )
    try {
      await Promise.race([
        seleniumImageRequested,
        selenium.then(result => {
          throw new Error('WebDriver exited before requesting the held image: ' + String(result))
        }),
      ])
      const page = await browser.newPage()
      await executeBrowserOperation('browser.navigation.goto@1', {
        world: { page, sealedBaseUrl: origin + '/checkout' },
        baseUrl: origin + '/checkout',
        inputs: { url: '/payment?runner=cucumber' },
        resolveLocator: () => {
          throw Error('Navigation must not resolve a locator')
        },
      })
      expect(page.url()).toBe(origin + '/receipt?runner=cucumber')
      expect(await page.evaluate(() => document.readyState)).toBe('interactive')
      expect([...pending.keys()].sort()).toEqual(['cucumber', 'selenium'])
      expect(seleniumFinished).toBe(false)
      for (const response of pending.values()) response.writeHead(404).end()
      const result = await selenium
      if (result instanceof Error) throw result
      expect(result.stdout.trim()).toBe('Receipt')
    } finally {
      for (const response of pending.values()) if (!response.writableEnded) response.writeHead(404).end()
      await browser.close()
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
      await selenium
    }
  },
  30000,
)
