import { execFileSync, spawn } from 'node:child_process'
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { basename, join } from 'node:path'

// Keep the provider double inside a disposable app. The shipped app has no fixture switch.
const repo = process.cwd()
const scratch = join(repo, '.appraisejs')
mkdirSync(scratch, { recursive: true })
const app = mkdtempSync(join(scratch, 'e2e-chat-'))
process.once('exit', () => rmSync(app, { recursive: true, force: true, maxRetries: 3 }))

const database = process.env.APPRAISE_E2E_CHAT_JOURNEY_DB
if (!database || process.env.DATABASE_URL !== `file:${database}` || existsSync(database)) {
  throw new Error('The chat Journey fixture requires a fresh SQLite file.')
}
execFileSync(process.execPath, ['e2e/apply-migrations.mjs'], { stdio: 'inherit' })
for (const entry of ['packages', 'scripts', 'public', 'node_modules', 'config', 'prisma']) {
  symlinkSync(join(repo, entry), join(app, entry), 'dir')
}
for (const entry of ['package.json', 'tsconfig.json', 'postcss.config.mjs', 'tailwind.config.ts']) {
  copyFileSync(join(repo, entry), join(app, entry))
}
cpSync('src', join(app, 'src'), {
  recursive: true,
  filter: file => basename(file) !== 'graphify-out' && !/\.test\.tsx?$/.test(file),
})
copyFileSync(
  'e2e/helpers/chat-journey-provider.ts',
  join(app, 'src/lib/quality-journey/codex-app-server/managed-analysis-sender.ts'),
)
writeFileSync(
  join(app, 'next.config.mjs'),
  `export default {devIndicators:false,serverExternalPackages:['@napi-rs/keyring','koffi','undici'],turbopack:{root:${JSON.stringify(repo)}}}`,
)

const controlled = process.argv[3] === '--controlled-design'
if (
  controlled &&
  (process.env.APPRAISE_E2E_NATIVE_JOURNEY_RUNTIME === '1' ||
    process.env.APPRAISE_E2E_NATIVE_MUTATION_PERMISSION === '1')
) {
  // Only the disposable synthetic app receives this diagnostic. Production logs
  // intentionally omit arbitrary error messages.
  const runtime = join(app, 'src/services/coordinator/quality-journey-runtime-service.ts')
  const text = readFileSync(runtime, 'utf8')
  const anchor = 'if (!terminal(run.status)) throw error'
  if (!text.includes(anchor)) throw Error('Missing controlled Journey diagnostic anchor')
  writeFileSync(
    runtime,
    text.replace(
      anchor,
      "if (!terminal(run.status)) { console.error('Controlled native launch refusal', error instanceof Error ? error.message.slice(0, 1000) : 'Unknown'); throw error }",
    ),
  )
  const admission = join(app, 'src/services/engine-native/native-journey-run.ts')
  const admissionSource = readFileSync(admission, 'utf8')
  const admissionMarker = 'const recorded = await recordNativeJourneyPrelaunchRefusal('
  if (admissionSource.includes(admissionMarker))
    writeFileSync(
      admission,
      admissionSource.replace(
        admissionMarker,
        "console.error('Controlled native launch refusal', error instanceof Error ? error.message.slice(0, 1000) : 'Unknown')\n" +
          admissionMarker,
      ),
    )
  if (process.env.APPRAISE_E2E_NATIVE_ADMISSION_REFUSAL === '1') {
    const admissionSource = readFileSync(admission, 'utf8')
    const faultPoint = 'const { sealedDefinitions } = await resolveAuthoredDefinitions({'
    if (!admissionSource.includes(faultPoint)) throw Error('Missing native prelaunch fault point')
    writeFileSync(
      admission,
      admissionSource.replace(
        faultPoint,
        "if (process.env.APPRAISE_E2E_NATIVE_ADMISSION_REFUSAL === '1') throw Error('Controlled synthetic prelaunch refusal')\n" +
          faultPoint,
      ),
    )
  }
  const route = join(app, 'src/app/api/quality-journeys/[journeyId]/prepared-source/route.ts')
  const source = readFileSync(route, 'utf8')
  const marker = '// Frozen-source verification can contain identifiers; do not expose unfiltered internals.'
  if (!source.includes(marker)) throw Error('Missing controlled preparation diagnostic anchor')
  writeFileSync(
    route,
    source.replace(
      marker,
      marker +
        "\nconsole.error('Controlled native preparation refusal', error instanceof Error ? error.message.slice(0, 1000) : 'Unknown')",
    ),
  )
}
if (controlled && process.env.APPRAISE_E2E_NATIVE_HTTPS_JOURNEY === '1') {
  const ca =
    process.env.APPRAISE_E2E_NATIVE_DIRECT_HTTPS_JOURNEY === '1'
      ? process.env.APPRAISE_NATIVE_DIRECT_HTTPS_CA_FILE
      : join(process.env.APPRAISE_NATIVE_HTTPS_DIRECTORY, 'ca.pem')
  const nss = join(app, '.pki', 'nssdb')
  // The owned HTTPS worker forbids executable/cache overrides. Point its
  // disposable HOME's normal pinned Chromium cache at the test-installed copy.
  if (process.env.PLAYWRIGHT_BROWSERS_PATH) {
    const cache = join(app, '.cache')
    mkdirSync(cache, { recursive: true, mode: 0o700 })
    symlinkSync(process.env.PLAYWRIGHT_BROWSERS_PATH, join(cache, 'ms-playwright'), 'dir')
  }

  mkdirSync(nss, { recursive: true, mode: 0o700 })
  execFileSync('certutil', ['-N', '-d', 'sql:' + nss, '--empty-password'], { stdio: 'inherit' })
  execFileSync('certutil', ['-A', '-d', 'sql:' + nss, '-n', 'Owned native synthetic CA', '-t', 'C,,', '-i', ca], {
    stdio: 'inherit',
  })
}
if (controlled) {
  execFileSync(process.execPath, ['--import', 'tsx', 'scripts/sync-step-definitions.ts'], { stdio: 'inherit' })
}
// Project chat and the explicit Journey form both offer ChatGPT.
// Keep its account lookup and dispatch inside this disposable fixture too.
copyFileSync('e2e/helpers/journey-design-provider.ts', join(app, 'src/services/coordinator/chatgpt-journey-sender.ts'))

const { APPRAISE_E2E_NATIVE_HTTPS_FIXTURE_DIR: privateFixtureDir, ...appEnv } = process.env
void privateFixtureDir
const server = spawn(
  process.execPath,
  ['node_modules/next/dist/bin/next', 'dev', '-H', '127.0.0.1', '-p', process.argv[2]],
  {
    cwd: app,
    stdio: 'inherit',
    env: {
      ...appEnv,
      // Serialize capsule writes and concurrent Journey reads on the disposable SQLite server.
      DATABASE_URL: process.env.DATABASE_URL + '?connection_limit=1' + (controlled ? '&socket_timeout=30' : ''),
      ...(controlled ? { HOME: app } : {}),
      APPRAISE_E2E_CONTROLLED_DESIGN: controlled ? '1' : '0',
      APPRAISE_LOCAL_CLAUDE_JOURNEY_ENABLED: 'false',
      ENVIRONMENT: 'local',
    },
  },
)
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => server.kill(signal))
server.once('exit', code => process.exit(code ?? 0))
