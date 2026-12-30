import type { PrismaClient } from '@prisma/client'

import prisma from '@/config/db-config'

const redacted = '[REDACTED]'
const maximumLength = 24_000

/** Passwords that this project's environments refer to. They can appear in errors and logs. */
async function environmentPasswords(targetProjectId: string, client: PrismaClient) {
  const rows = await client.environment.findMany({
    where: { targetProjectId, passwordEnvironmentVariable: { not: null } },
    select: { passwordEnvironmentVariable: true },
  })
  const values = rows.flatMap(row => process.env[row.passwordEnvironmentVariable ?? ''] ?? [])
  return [...new Set(values.filter(value => value.length >= 4))].sort((a, b) => b.length - a.length)
}

/** Blank out sign-in secrets in one piece of text, and keep everything else readable. */
export function redactSecrets(text: string, known: readonly string[] = []) {
  return known
    .reduce((value, secret) => value.replaceAll(secret, redacted), text)
    .replace(/(https?:\/\/)[^\s/@]+@/giu, `$1${redacted}@`)
    .replace(/((?:set-)?cookie["']?\s*:\s*)[^\r\n]+/giu, `$1${redacted}`)
    .replace(/\b(bearer|basic)\s+[\w.~+/=-]{8,}/giu, `$1 ${redacted}`)
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]*/gu, redacted)
    .replace(/\b(?:sk|pk|rk|ghp|gho|ghu|ghs|github_pat|xox[abprs])[-_][\w-]{16,}|\bAKIA[A-Z0-9]{16}\b/gu, redacted)
    .replace(
      /((?:password|passwd|passcode|secret|token|credential|api[_-]?key|session[_-]?id)["']?\s*[=:]\s*)("[^"\r\n]*"|'[^'\r\n]*'|[^\s,;&}]+)/giu,
      `$1${redacted}`,
    )
    .replace(/^.*\b(?:password|passcode|secret)\b.*$/gimu, line =>
      /\b(?:fill|type|enter|input)/iu.test(line)
        ? line.replace(/"(?!password"|passcode"|secret")[^"]*"/giu, `"${redacted}"`)
        : line,
    )
}

function redactDeep(value: unknown, known: readonly string[]): unknown {
  if (typeof value === 'string') return redactSecrets(value, known)
  if (Array.isArray(value)) return value.map(item => redactDeep(item, known))
  if (value && typeof value === 'object' && !(value instanceof Date))
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redactDeep(item, known)]))
  return value
}

/** What a provider receives for one lookup: everything the lookup read, without secrets, up to a fixed size. */
export async function projectDataForProvider(targetProjectId: string, data: unknown, client: PrismaClient = prisma) {
  const safe = redactDeep(data, await environmentPasswords(targetProjectId, client))
  const text = JSON.stringify(safe)
  if (text.length <= maximumLength) return safe
  return {
    cutShort: true,
    note: 'Too long to include in full. Ask for less at a time.',
    start: text.slice(0, maximumLength),
  }
}
