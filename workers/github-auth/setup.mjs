import { randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { pathToFileURL } from 'node:url'
import { Writable } from 'node:stream'

function wrangler(...args) {
  execFileSync(process.execPath, ['node_modules/wrangler/bin/wrangler.js', ...args], { stdio: 'inherit' })
}
async function ask(prompt, hidden = false) {
  const output = hidden
    ? new Writable({
        write(_chunk, _encoding, done) {
          done()
        },
      })
    : process.stdout
  const rl = createInterface({ input: process.stdin, output, terminal: true, historySize: 0 })
  try {
    process.stdout.write(prompt)
    return (await rl.question('')).trim()
  } finally {
    rl.close()
    if (hidden) process.stdout.write('\n')
  }
}
async function setup() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('Run setup in an interactive terminal.')
  if (!process.env.CLOUDFLARE_ACCOUNT_ID && (await ask('Open Cloudflare login? [Y/n] ')).toLowerCase() !== 'n')
    wrangler('login')
  wrangler('whoami')
  const account =
    process.env.CLOUDFLARE_ACCOUNT_ID || (await ask('Cloudflare Workers account ID (32 hex characters): '))
  if (!/^[a-f0-9]{32}$/i.test(account)) throw new Error('Check the Cloudflare account ID.')
  process.env.CLOUDFLARE_ACCOUNT_ID = account
  const slug =
    process.env.GITHUB_APP_SLUG || (await ask('GitHub app slug [appraisejs-automation]: ')) || 'appraisejs-automation'
  const client = process.env.GITHUB_CLIENT_ID || (await ask('GitHub App Client ID: '))
  if (!/^[a-z0-9-]+$/.test(slug) || !/^Iv[.a-zA-Z0-9]{10,40}$/.test(client))
    throw new Error('Check the slug and Client ID (not the numeric App ID).')
  console.log(
    'First deployment to appraisejs-github-auth.hasnatjamil2018.workers.dev for github.com/apps/' +
      slug +
      '. This generates a new handoff key and invalidates existing sign-ins on refresh. Use npm run deploy for updates.',
  )
  if ((await ask('Type deploy to continue: ')) !== 'deploy') return
  const secret = await ask('GitHub App client secret (hidden): ', true)
  await deploy(slug, client, secret)
}
export async function deploy(slug, client, secret) {
  if (!/^[a-zA-Z0-9_-]{20,128}$/.test(secret)) throw new Error('Check the client secret.')
  const dir = mkdtempSync(join(tmpdir(), 'appraise-auth-'))
  try {
    const path = join(dir, 'secrets.json')
    writeFileSync(
      path,
      JSON.stringify({
        GITHUB_APP_SLUG: slug,
        GITHUB_CLIENT_ID: client,
        GITHUB_CLIENT_SECRET: secret,
        HANDOFF_KEY: randomBytes(32).toString('base64url'),
      }),
      { mode: 0o600 },
    )
    wrangler('deploy', '--secrets-file', path)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  const health = await fetch('https://appraisejs-github-auth.hasnatjamil2018.workers.dev/health', {
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  })
    .then(r => r.json())
    .catch(() => null)
  console.log(
    health?.service === 'appraisejs-github-auth'
      ? 'Service online. Test Connect GitHub in Repository.'
      : 'Deployment finished. Check https://appraisejs-github-auth.hasnatjamil2018.workers.dev/health after DNS and TLS activate.',
  )
}
if (import.meta.url === pathToFileURL(process.argv[1]).href)
  setup().catch(error => {
    console.error(error.status ? 'Wrangler failed. Check the Cloudflare account and domain.' : error.message)
    process.exitCode = 1
  })
