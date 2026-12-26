// Simulated sign-in only. Creates the profile the way the app does, then seeds a made-up credential.
import { createHash, randomUUID } from 'node:crypto'
import { writeFile, mkdir, copyFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { Entry } from '@napi-rs/keyring'
import { profileDirectory } from '../../src/services/provider-connection/claude-code-cli'
const profile = await profileDirectory()
await writeFile(path.join(profile, '.claude.json'), JSON.stringify({ hasCompletedOnboarding: true, oauthAccount: { accountUuid: randomUUID(), organizationUuid: randomUUID(), emailAddress: 'simulated@example.test', organizationName: 'Simulated' } }))
const service = `Claude Code-credentials-${createHash('sha256').update(profile).digest('hex').slice(0, 8)}`
Entry.withTarget(`${service}/claude-code-user`, service, 'claude-code-user').setSecret(Buffer.from(JSON.stringify({ claudeAiOauth: { accessToken: 'sk-ant-oat01-simulated', refreshToken: 'sk-ant-ort01-simulated', expiresAt: Date.now() + 6 * 3600e3, scopes: ['user:inference', 'user:profile'], subscriptionType: 'max' } })))
const bin = path.join(homedir(), '.local', 'bin')
await mkdir(bin, { recursive: true })
await copyFile(process.env.CLAUDE_SOURCE!, path.join(bin, 'claude.exe'))
console.log('seeded', profile)
process.exit(0)
