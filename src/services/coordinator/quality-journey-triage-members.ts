import { z } from 'zod'

const sealedMember = z.object({
  preparedCapsuleId: z.string().min(1),
  testCaseId: z.string().min(1),
  scenarioRevisionId: z.string().min(1),
  result: z.enum(['PASSED', 'FAILED', 'SKIPPED', 'UNKNOWN']),
})

// The receipt and frozen execution selection must be a bijection. Match by
// identifiers even when the report or receipt orders scenarios differently.
export function sealedScenarioResults(
  members: { preparedCapsuleId: string; scenarioRevisionId: string; testCaseId: string }[],
  value: unknown,
) {
  if (members.length < 2) return
  const sealed = z.array(sealedMember).length(members.length).safeParse(value)
  if (!sealed.success) return
  const byCapsule = new Map(sealed.data.map(row => [row.preparedCapsuleId, row]))
  if (
    byCapsule.size !== members.length ||
    new Set(sealed.data.map(row => row.testCaseId)).size !== members.length ||
    new Set(sealed.data.map(row => row.scenarioRevisionId)).size !== members.length
  )
    return
  const results = []
  for (const member of members) {
    const row = byCapsule.get(member.preparedCapsuleId)
    if (!row || row.testCaseId !== member.testCaseId || row.scenarioRevisionId !== member.scenarioRevisionId) return
    byCapsule.delete(member.preparedCapsuleId)
    results.push(row)
  }
  return results
}
