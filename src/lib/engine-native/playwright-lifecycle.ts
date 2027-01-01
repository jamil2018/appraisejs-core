/**
 * The same source is retained by the managed run and exported project.
 * Only managed runs provide the optional private POSIX lifecycle socket.
 */
export const playwrightLifecycleSource = `const { randomUUID } = require('node:crypto')
const net = require('node:net')
const { existsSync } = require('node:fs')

function message(socketPath, type, id, token) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ path: socketPath })
    const deadline = setTimeout(() => finish(new Error('Native lifecycle acknowledgement timed out.')), 5000)
    let settled = false
    let response = ''
    function finish(error) {
      if (settled) return
      settled = true
      clearTimeout(deadline)
      socket.destroy()
      if (error) reject(error)
      else resolve()
    }
    socket.setEncoding('utf8')
    socket.on('connect', () => socket.write(JSON.stringify({ type, id, ...(token ? {token} : {}) }) + '\\n'))
    socket.on('data', chunk => {
      response += chunk
      if (response.length > 1024) finish(new Error('Native lifecycle acknowledgement exceeds size limit.'))
    })
    socket.on('error', error => finish(error))
    socket.on('end', () => {
      try {
        if (!response.endsWith('\\n') || response.indexOf('\\n') !== response.length - 1)
          throw Error('Native lifecycle acknowledgement is not exactly one line.')
        const ack = JSON.parse(response)
        if (!ack || Object.keys(ack).length !== 2 || ack.type !== 'ack' || ack.id !== id)
          throw Error('Native lifecycle acknowledgement does not match this browser.')
        finish()
      } catch (error) { finish(error) }
    })
    socket.on('close', () => finish(new Error('Native lifecycle socket closed without acknowledgement.')))
  })
}

async function withOwnedBrowser(launch, use) {
  const socketPath = process.env.APPRAISE_NATIVE_LIFECYCLE_SOCKET
  const id = randomUUID()
  const token=process.platform==='win32' && process.env.APPRAISE_NATIVE_LIFECYCLE_TOKEN
  if (socketPath) {
    if(process.platform==='win32' && (!token || process.env.APPRAISE_NATIVE_WINDOWS_QUALIFICATION!=='1'))throw Error('Managed Windows lifecycle capability missing.')
    await message(socketPath, 'launch', id,token)
  }
  // A launch rejection never earns a closure acknowledgement.
  let browser
  if(token)delete process.env.APPRAISE_NATIVE_LIFECYCLE_TOKEN
  try { browser = await launch() } finally { if(token)process.env.APPRAISE_NATIVE_LIFECYCLE_TOKEN=token }
  // Managed cancellation and normal teardown share exactly one close/ack.
  // The private signal is existence-only; no artifact data or code is read.
  const cancelFile = socketPath && process.env.APPRAISE_NATIVE_CANCEL_FILE
  let closePromise
  let cancelled = false
  let timer
  function closeOwnedBrowser(reason) {
    if (!closePromise) closePromise = (async () => {
      // Already disconnected is not positive close evidence (e.g. browser crash).
      const wasConnected = browser.isConnected()
      await browser.close({ reason })
      if (socketPath) {
        if (!wasConnected || browser.isConnected())
          throw Error('Cannot acknowledge a browser without observed closure.')
        await message(socketPath, 'closed', id,token)
      }
    })()
    return closePromise
  }
  function checkCancellation() {
    if (!cancelFile || cancelled || !existsSync(cancelFile)) return
    cancelled = true
    if (timer) clearInterval(timer)
    // A rejection must remain observable in teardown, not an unhandled
    // promise or a fabricated acknowledgement. Parent may force termination.
    void closeOwnedBrowser('Managed native run cancelled.').catch(() => {})
  }
  if (cancelFile) {
    timer = setInterval(checkCancellation, 100)
    timer.unref()
    checkCancellation()
  }
  try {
    if (cancelled) throw Error('Managed native run cancelled.')
    await use(browser)
  } finally {
    if (timer) clearInterval(timer)
    await closeOwnedBrowser(cancelled ? 'Managed native run cancelled.' : 'Test ended.')
    if (cancelled) throw Error('Managed native run cancelled.')
  }
}

module.exports = { withOwnedBrowser }
`

export const playwrightFixtureSource = `const { test: base } = require('@playwright/test')
const { withOwnedBrowser } = require('./lifecycle.cjs')
const { startOriginProxy, guardContext, startDirectHttpsTransport, guardDirectHttpsContext } = require('./managed-policy.cjs')
const managedPolicies = new WeakMap()

// The native context/page fixtures remain Playwright-owned. Override only the
// worker-scoped browser fixture so the exact launcher and close are observed.
const test = base.extend({
  browser: [async ({ playwright, browserName, connectOptions }, use) => {
    if (browserName !== 'chromium' || connectOptions)
      throw Error('This artifact requires a locally launched Chromium browser.')
    if(process.env.APPRAISE_NATIVE_PERMISSION_MODE && process.env.APPRAISE_NATIVE_POLICY !== '1') throw Error('Native per-request permission requires managed origin policy.')
    if((process.env.APPRAISE_NATIVE_HTTPS_POLICY||process.env.APPRAISE_NATIVE_HTTPS_DIRECTORY||process.env.APPRAISE_NATIVE_HTTPS_TRUST_HASH)&&process.env.APPRAISE_NATIVE_POLICY!=='1')throw Error('Managed HTTPS requires its exact origin policy.')
    const direct=process.env.APPRAISE_NATIVE_DIRECT_HTTPS_POLICY
    if((direct||process.env.APPRAISE_NATIVE_DIRECT_HTTPS_CA_FILE||process.env.APPRAISE_NATIVE_DIRECT_HTTPS_TRUST_HASH||process.env.APPRAISE_NATIVE_DIRECT_HTTPS_OWNED_LOOPBACK||process.env.APPRAISE_NATIVE_DIRECT_HTTPS_SESSION_POLICY)&&
      (process.env.APPRAISE_NATIVE_POLICY!=='1'||direct!=='authorized-request-v1'))throw Error('Managed direct HTTPS requires its exact mode.')
    const policy = process.env.APPRAISE_NATIVE_POLICY === '1'
      ? await (direct?startDirectHttpsTransport:startOriginProxy)(process.env.APPRAISE_BASE_URL, process.env.APPRAISE_ALLOW_CHANGES === 'true')
      : undefined
    try {
      if((policy?.httpsMode||policy?.directMode)&&(process.env.CHROME_BIN||process.env.PLAYWRIGHT_BROWSERS_PATH))throw Error('Managed HTTPS requires the pinned default Chromium browser.')
      await withOwnedBrowser(async () => {
        const browser = await playwright.chromium.launch({
          ...(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : {}),
          ...(policy ? { args: policy.args } : {}),
          ...(policy?.permission||policy?.httpsMode||policy?.directMode ? {env:Object.fromEntries(Object.entries(process.env).filter(([name])=>!['APPRAISE_NATIVE_PERMISSION_TOKEN','APPRAISE_NATIVE_PERMISSION_SOCKET','APPRAISE_NATIVE_HTTPS_DIRECTORY','APPRAISE_NATIVE_HTTPS_TRUST_HASH','APPRAISE_NATIVE_DIRECT_HTTPS_CA_FILE','APPRAISE_NATIVE_DIRECT_HTTPS_TRUST_HASH','APPRAISE_NATIVE_DIRECT_HTTPS_POLICY','APPRAISE_NATIVE_DIRECT_HTTPS_OWNED_LOOPBACK','APPRAISE_NATIVE_DIRECT_HTTPS_SESSION_POLICY'].includes(name)))} : {}),
        })
        if(policy) managedPolicies.set(browser,policy)
        return browser
      }, use)
    } finally { if(policy) await policy.close() }
  }, { scope: 'worker', timeout: 60000 }],
  context: async ({ context, browser, ignoreHTTPSErrors }, use, testInfo) => {
    const policy=managedPolicies.get(browser)
    if(policy?.httpsMode&&ignoreHTTPSErrors)throw Error('Managed HTTPS requires normal browser certificate verification.')
    if(policy?.directMode) await guardDirectHttpsContext(context,policy,use,testInfo)
    else if(policy) await guardContext(context,policy,use,testInfo)
    else await use(context)
  },
})
function beginPermissionAction(page,caseId,stepId,action) {
  const policy=managedPolicies.get(page.context().browser())
  return policy?.permission?.begin(caseId,stepId,action)
}
async function finishPermissionAction(handle) {
  if(handle)await handle.finish()
}
function bindManagedCredentialScope(page,values) {
  const policy=managedPolicies.get(page.context().browser())
  if(!policy?.permission||policy.directMode)throw Error('Managed credential transport requires exact qualified native permission scope.')
  policy.protectCredentials(values)
}
module.exports = { test,beginPermissionAction,finishPermissionAction,bindManagedCredentialScope }
`
