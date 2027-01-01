import { z } from 'zod'

/** Only explicit log Actions may publish a diagnostic. Unknown browser values,
 * passwords and opaque handles are never serialized; synthetic generated data
 * can be shown in the local report after an explicit log Action. */
export const nativeVariableDiagnostic = z.union([
  z
    .object({
      type: z.enum(['string', 'sensitive', 'download', 'artifactPath', 'screenshot', 'popup']),
      value: z.literal('[REDACTED]'),
    })
    .strict(),
  z
    .object({
      type: z.literal('synthetic'),
      value: z
        .string()
        .max(500)
        .regex(/^[^\x00-\x1f\x7f]*$/),
    })
    .strict(),
])
export function readNativeVariableDiagnostic(value: string | null | undefined) {
  if (!value) return null
  try {
    const parsed = nativeVariableDiagnostic.safeParse(JSON.parse(value))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}
