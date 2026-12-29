import assert from 'node:assert/strict'

const repository = 'https://github.com/jamil2018/appraisejs-core'
const guide = '/getting-started/installation/'

export function checkDeployment(record, deployment, status) {
  const { preview } = record.docs
  assert.equal(String(deployment.id), preview.deployment)
  assert.equal(deployment.sha, record.pins.docs, 'Deployment is from a different docs revision')
  assert.equal(deployment.environment, 'Preview')
  assert.equal(status.state, 'success')
  const url = new URL(status.environment_url)
  assert.equal(url.protocol, 'https:')
  assert.equal(url.href, url.origin + '/')
  assert.equal(url.href, new URL(preview.url).href, 'Use the exact successful deployment URL')
  return url.origin
}

export async function deploymentOrigin(record) {
  const id = record.docs.preview.deployment
  assert.match(id, /^[1-9][0-9]*$/)
  const api = async path => {
    const response = await fetch('https://api.github.com/repos/jamil2018/appraisejs-docs/deployments/' + id + path, {
      signal: AbortSignal.timeout(15000),
    })
    assert(response.ok, 'Could not read public docs deployment metadata: ' + response.status)
    return response.json()
  }
  return checkDeployment(record, await api(''), (await api('/statuses'))[0])
}

function checkPackageVersion(version, examples, notice) {
  const pinned = 'npx create-appraisejs@' + version
  const stated = notice.match(/app, CLI and scaffolder in this checkout are version (\d+\.\d+\.\d+)\.(?:\s|$)/i)
  if (stated) assert.equal(stated[1], version, 'Source package version differs from the candidate')
  if (examples.length) assert.deepEqual(examples, [pinned], 'Expected the exact installer version')
  else assert(stated, 'Missing source package version')
}

export function checkInstructions(pins, links, examples, copied, notice = '') {
  const link = repository + '/tree/' + pins.core
  const checkout = 'git switch --detach ' + pins.core
  const lines = copied
    .trim()
    .split(/\r?\n/)
    .map(line => line.trim())
  assert.deepEqual(links, [link], 'Installation revision link must match the candidate')
  checkPackageVersion(pins.version, examples, notice)
  assert.equal(lines[0], 'git clone --branch appraise-1.0 --single-branch ' + repository + '.git')
  assert.equal(lines[1], 'cd appraisejs-core')
  assert.equal(lines[2], checkout, 'Copy must pin the approved core before installation')
  assert.deepEqual(lines.slice(3), [
    'npm ci',
    'npm --prefix packages/appraisejs ci',
    'npm --prefix packages/create-appraisejs ci',
    'npm run setup-env',
  ])
  return { link, version: pins.version, checkout }
}

// Observe the active page and clipboard. Never execute commands supplied by the site.
export async function inspectGuide(browser, origin, pins) {
  const context = await browser.newContext()
  try {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin })
    const page = await context.newPage()
    await page.goto(origin + '/', { waitUntil: 'domcontentloaded' })
    assert.equal(page.url(), origin + '/')
    const install = page.getByRole('link', { name: /^Install AppraiseJS/ })
    await install.first().waitFor()
    const targets = await install.evaluateAll(nodes => nodes.map(a => a.href))
    assert.deepEqual([...new Set(targets)], [origin + guide])
    await install.first().click()
    await page.waitForURL(origin + guide)
    const article = page.locator('.sl-markdown-content')
    const block = article.locator('.expressive-code').filter({ hasText: 'git clone' })
    await block.hover()
    await page.evaluate(() => navigator.clipboard.writeText(''))
    await block.getByRole('button', { name: /copy/i }).click()
    await page.waitForFunction(async () => (await navigator.clipboard.readText()).length > 0)
    const copied = await page.evaluate(() => navigator.clipboard.readText())
    const links = await article
      .locator('a[href^="' + repository + '/tree/"]')
      .evaluateAll(nodes => nodes.map(a => a.href))
    const examples = await article.locator('code').filter({ hasText: 'npx create-appraisejs' }).allTextContents()
    const notice = await article.locator('aside').filter({ hasText: 'core revision' }).innerText()
    const expected = checkInstructions(pins, links, examples, copied, notice.replace(/\s+/g, ' '))
    assert((await block.innerText()).includes(expected.checkout), 'Displayed checkout differs from the copied pin')
    return { ...expected, guide: page.url(), docs: pins.docs }
  } finally {
    await context.close()
  }
}

export async function verifyPreview(chromium, record) {
  const origin = await deploymentOrigin(record)
  const browser = await chromium.launch()
  try {
    return await inspectGuide(browser, origin, record.pins)
  } finally {
    await browser.close()
  }
}
