import { z } from 'zod'
// A public route on the deployment under test, never a host, credentials or a query.
export const publicCollectionPath = z
  .string()
  .max(160)
  .regex(/^\/(?:[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*)?$/)

export const repositoryTestDataSchema = z.union([
  z.strictObject({ mode: z.literal('fixed') }),
  z.strictObject({ mode: z.literal('live'), referencePath: publicCollectionPath }),
])
export function checkKey(revision: string, testCaseId: string) {
  return JSON.stringify([revision, testCaseId])
}
