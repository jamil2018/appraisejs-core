import { createHash } from 'node:crypto'
import { Entry } from '@napi-rs/keyring'
import { z } from 'zod'

export type AccountScope = { targetProjectId: string; environmentId: string; baseUrl: string }
export const accountSchema = z
  .object({ username: z.string().trim().min(1).max(200), password: z.string().min(1).max(512) })
  .strict()
  .refine(a => !a.username.includes('\0') && !a.password.includes('\0') && Buffer.byteLength(JSON.stringify(a)) <= 1200)
const service = 'com.appraisejs.environment-automation.v1'

export function accountReference(scope: AccountScope) {
  const url = new URL(scope.baseUrl)
  if (
    !scope.environmentId ||
    !scope.targetProjectId ||
    !['https:', 'http:'].includes(url.protocol) ||
    url.username ||
    url.password
  )
    throw new Error('Invalid automation environment.')
  return (
    'osaccount_' +
    createHash('sha256')
      .update(JSON.stringify([scope.targetProjectId, scope.environmentId, url.href]))
      .digest('hex')
  )
}
function entry(scope: AccountScope) {
  if (process.platform !== 'win32' && process.platform !== 'darwin') throw new Error('Unsupported credential store.')

  return new Entry(service, accountReference(scope))
}
export function readAutomationAccount(scope: AccountScope) {
  try {
    const raw = entry(scope).getPassword()
    return raw === null ? undefined : accountSchema.parse(JSON.parse(raw))
  } catch {
    throw new Error('Cannot read the automation account from the local credential store.')
  }
}
export function saveAutomationAccount(scope: AccountScope, value: z.infer<typeof accountSchema>) {
  try {
    const store = entry(scope)
    const data = JSON.stringify(accountSchema.parse(value))
    if (store.getPassword() !== null) throw new Error()
    store.setPassword(data)
    if (store.getPassword() !== data) throw new Error()
  } catch {
    throw new Error('Could not create the local automation account.')
  }
}
