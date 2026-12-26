import { installAgentMemory } from './agent-memory/install.mjs'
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
if (controlled) {
  execFileSync(process.execPath, ['--import', 'tsx', 'scripts/sync-step-definitions.ts'], { stdio: 'inherit' })
}
// Project chat and the explicit Journey form both offer ChatGPT.
// Keep its account lookup and dispatch inside this disposable fixture too.
copyFileSync('e2e/helpers/journey-design-provider.ts', join(app, 'src/services/coordinator/chatgpt-journey-sender.ts'))

if (process.argv[4] === '--intelligence') {
  if (!controlled) throw Error('Expected controlled design')
  const connection = join(app, 'src/services/provider-connection/chatgpt-connection-service.ts')
  copyFileSync('e2e/helpers/intelligence-chat.ts', connection)
  const journey = join(app, 'src/services/coordinator/chatgpt-journey-sender.ts')
  const fixture = readFileSync(journey, 'utf8')
  const dispatch = 'return JSON.stringify(fixtureResponse(prompt))'
  if (!fixture.includes(dispatch)) throw Error('Check the disposable Journey transport')
  writeFileSync(
    journey,
    "import { auditRequest } from '../provider-connection/chatgpt-connection-service'\n" +
      fixture.replace(dispatch, "auditRequest('journey', prompt)\n      " + dispatch),
  )
  const sender = join(app, 'src/services/conversation/chatgpt-reply-provider.ts')
  const source = readFileSync(sender, 'utf8')
  const session = "import { openResponseTurn } from '../provider-connection/chatgpt-session'"
  if (!source.includes(session) || !source.includes('transport = fetch'))
    throw Error('Check the disposable Chat transport')
  writeFileSync(
    sender,
    source.replace(
      session,
      "import { openResponseTurn, transport as fetch } from '../provider-connection/chatgpt-connection-service'",
    ),
  )
  if (process.argv[5] === '--agent-memory') installAgentMemory(app)
}

const server = spawn(
  process.execPath,
  ['node_modules/next/dist/bin/next', 'dev', '-H', '127.0.0.1', '-p', process.argv[2]],
  {
    cwd: app,
    stdio: 'inherit',
    env: {
      ...process.env,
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
