import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { version } from './pair.mjs'

async function bootstrap(app, baseURL) {
  const entry = join(app, 'node_modules/appraisejs/dist/cli.js')
  const require = createRequire(entry)
  const { Client } = require('@modelcontextprotocol/sdk/client/index.js')
  const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js')
  const client = new Client({ name: 'release-rehearsal', version })
  const setup = execFileSync('npm', ['run', 'setup:mcp'], {
    cwd: app,
    encoding: 'utf8',
    env: { ...process.env, APPRAISE_MCP_BASE_URL: baseURL },
  })
  const config = JSON.parse(setup.slice(setup.indexOf('{'), setup.lastIndexOf('}') + 1)).appraisejs
  assert.deepEqual(config.args, [entry, 'mcp', '--cwd', app, '--base-url', baseURL])
  const transport = new StdioClientTransport({ ...config, cwd: app })
  try {
    await client.connect(transport)
    assert.equal(client.getServerVersion().version, version)
    const { tools } = await client.listTools()
    assert(tools.some(tool => tool.name === 'project_diagnostic'))
    const diagnostic = await client.callTool({
      name: 'project_diagnostic',
      arguments: { observedTools: tools.map(tool => tool.name) },
    })
    assert(!diagnostic.isError, 'Local MCP diagnostic failed')
    console.log('Installed MCP initialized and returned a project diagnostic')
  } finally {
    await client.close()
  }
}

async function serverReady(child, url) {
  for (let i = 0; i < 120; i++) {
    assert.equal(child.exitCode, null, 'Installed server stopped')
    const ready = await fetch(url, { signal: AbortSignal.timeout(4000) }).catch(() => null)
    if (ready?.ok) return
    await delay(1000)
  }
  throw new Error('Installed server did not become ready')
}

async function firstTest(app, url) {
  const { chromium } = createRequire(join(app, 'package.json'))('playwright')
  const browser = await chromium.launch()
  const site = createServer((_, response) => {
    response.setHeader('content-type', 'text/html')
    response.end('<main><h1>Local release fixture</h1></main>')
  })
  try {
    site.listen(0, '127.0.0.1')
    await once(site, 'listening')
    const page = await browser.newPage()
    await page.goto(url + '/projects')
    await page.getByText('Or test one page without AI').click()
    await page.getByRole('textbox', { name: 'Web address' }).fill('127.0.0.1:' + site.address().port)
    await page.getByRole('button', { name: 'Create and run test' }).click()
    const passed = p => p.getByRole('heading', { name: 'Run passed' }).waitFor({ timeout: 90000 })
    await passed(page)
    if (!new URL(page.url()).pathname.startsWith('/reports/')) {
      await page.locator('a[href*="/reports/"]').first().click()
      await page.waitForURL(url => url.pathname.startsWith('/reports/'))
      await passed(page)
    }
    const report = page.url()
    assert.match(new URL(report).pathname, /^\/reports\/[^/]+/)
    await page.close()
    const reopened = await browser.newPage()
    await reopened.goto(report)
    await passed(reopened)
    console.log('First local test passed and report reopened in a fresh context')
  } finally {
    site.close()
    await browser.close()
  }
}

export async function probe(app, flavor, cli, port) {
  const url = 'http://127.0.0.1:' + port
  const child = spawn('npm', ['run', 'start', '--', '-p', String(port)], { cwd: app, detached: true, stdio: 'inherit' })
  try {
    await serverReady(child, url + '/projects')
    await firstTest(app, url)
    if (flavor === 'blank') execFileSync('npm', ['run', 'setup:agent', '--', '--install', cli], { cwd: app })
    execFileSync('npm', ['run', 'check:harness'], { cwd: app, stdio: 'inherit' })
    const actual = execFileSync('npm', ['exec', '--offline', '--', 'appraisejs', '--version'], {
      cwd: app,
      encoding: 'utf8',
    }).trim()
    assert.equal(actual, version)
    await bootstrap(app, url)
    return { flavor, reportReopened: true, cli: actual, mcp: version }
  } finally {
    if (child.exitCode === null) {
      process.kill(-child.pid, 'SIGTERM')
      await once(child, 'exit')
    }
  }
}
