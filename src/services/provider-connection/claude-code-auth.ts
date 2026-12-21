import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { open, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'

import { profileDirectory, type ClaudeCodeReply } from './claude-code-cli'

export type ClaudeLogin = 'account' | 'console'

const diagnostic = z.object({
  loggedIn: z.boolean(),
  authMethod: z.string().optional(),
  apiProvider: z.string().optional(),
  apiKeySource: z.string().nullish(),
  email: z.string().trim().nullish(),
  orgId: z.string().trim().nullish(),
  subscriptionType: z.string().nullish(),
})

const supportedLogin = z.discriminatedUnion('authMethod', [
  z.object({
    authMethod: z.literal('claude.ai'),
    subscriptionType: z.enum(['free', 'pro', 'max', 'ultra', 'team', 'enterprise']),
    apiKeySource: z.literal('none').nullish(),
  }),
  // Environment keys, helpers and ambiguous token logins cannot prove profile ownership.
  z.object({
    authMethod: z.literal('api_key'),
    apiKeySource: z.literal('/login managed key'),
    orgId: z.string().min(1),
    subscriptionType: z.null().optional(),
  }),
])

function identify(auth: z.infer<typeof diagnostic>) {
  if (!auth.loggedIn || auth.apiProvider !== 'firstParty' || !auth.email) return
  if (!supportedLogin.safeParse(auth).success) return
  const method: ClaudeLogin = auth.authMethod === 'claude.ai' ? 'account' : 'console'
  const fingerprint = createHash('sha256')
    .update('appraise.claude-code.account.v2\0')
    .update(JSON.stringify([method, auth.email, auth.orgId, auth.subscriptionType]))
    .digest('hex')
  return { method, fingerprint }
}

export function parseClaudeStatus(reply: ClaudeCodeReply) {
  const auth = diagnostic.parse(JSON.parse(reply.output))
  if (reply.exitCode !== (auth.loggedIn ? 0 : 1) || (!auth.loggedIn && auth.authMethod !== 'none')) {
    throw new Error('Claude Code returned inconsistent status.')
  }
  return { loggedIn: auth.loggedIn, account: identify(auth) }
}

// Outside Claude's writable profile. A cleared marker survives cancellation, failed logout and restarts.
// Only pre-existing Claude account sessions can predate explicit billing selection.
async function bindingPath() {
  return path.join(await profileDirectory('.appraise-claude-connection'), 'binding-v1')
}

export async function matchesClaudeBinding(account: NonNullable<ReturnType<typeof identify>>) {
  const file = await bindingPath()
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
      return undefined
    },
  )
  if (!handle) return account.method === 'account'
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.nlink !== 1 || info.uid !== process.getuid?.() || info.mode & 0o077 || info.size > 64)
      return false
    return (await handle.readFile('utf8')) === account.fingerprint
  } finally {
    await handle.close()
  }
}

export async function saveClaudeBinding(fingerprint = 'cleared') {
  const file = await bindingPath()
  const temporary = file + '.' + randomUUID()
  await writeFile(temporary, fingerprint, { flag: 'wx', mode: 0o600 })
  try {
    await rename(temporary, file)
  } finally {
    await rm(temporary, { force: true })
  }
}
