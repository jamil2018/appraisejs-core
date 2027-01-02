import { z } from 'zod'
import { nativeSessionOperation, nativeSessionResourceListSchema } from './native-session-contract'

const eventId = z.string().regex(/^[A-Za-z0-9._:-]{1,80}$/)
export const nativeSessionConfigurationSchema = z
  .object({
    version: z.literal(1),
    resources: nativeSessionResourceListSchema,
    events: z
      .array(
        z
          .object({
            id: eventId,
            operation: z.enum(['open', 'switch', 'authenticate', 'close']),
            session: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,31}$/),
            /** null means after the last native stock Action, not a mutable position index. */
            beforeStepId: z.string().min(1).max(200).nullable(),
          })
          .strict(),
      )
      .min(1)
      .max(64),
  })
  .strict()
  .refine(
    config => new Set(config.events.map(e => e.id)).size === config.events.length,
    'Each session event needs an exact unique identity.',
  )
export type NativeSessionConfiguration = z.infer<typeof nativeSessionConfigurationSchema>

export function parseNativeSessionConfiguration(value: string | null | undefined) {
  if (!value) return undefined
  if (value.length > 20000) throw Error('Native session resource configuration exceeds its size limit.')
  try {
    return nativeSessionConfigurationSchema.parse(JSON.parse(value))
  } catch {
    throw Error(
      'Invalid native session resource configuration. Check resource/event fields and exact saved step references.',
    )
  }
}

export function exampleSessionConfiguration(firstStepId: string): NativeSessionConfiguration {
  return {
    version: 1,
    resources: [
      {
        name: 'reviewer',
        identity: {
          ref: 'REVIEWER',
          loginPath: '/login',
          submitPath: '/signin',
          successPath: '/account',
          usernameSelector: '#username',
          passwordSelector: '#password',
          submitSelector: '#submit',
          successSelector: '#role',
          usernameField: 'username',
          passwordField: 'password',
          cookieName: 'fixtureAuth',
          reuse: 'case',
        },
      },
    ],
    events: [
      { id: 'open-reviewer', operation: 'open', session: 'reviewer', beforeStepId: firstStepId },
      { id: 'authenticate-reviewer', operation: 'authenticate', session: 'reviewer', beforeStepId: firstStepId },
      { id: 'close-reviewer', operation: 'close', session: 'reviewer', beforeStepId: null },
    ],
  }
}
export function sessionEventOperation(operation: NativeSessionConfiguration['events'][number]['operation']) {
  return nativeSessionOperation[operation]
}
