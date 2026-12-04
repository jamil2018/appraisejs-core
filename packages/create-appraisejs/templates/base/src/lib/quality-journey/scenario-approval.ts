import { hashCanonical } from './analysis-contracts'

type Context = { discoveryCompletionHash: string; graphJson: string; coverageRationale: string }
type Revision = { scenarioRevisionId: string; behavioralIntentHash: string; enrichmentHash: string; layoutHash: string }
export function unchangedApprovalContext(a: Context, b: Context) {
  return (
    a.discoveryCompletionHash === b.discoveryCompletionHash &&
    a.graphJson === b.graphJson &&
    a.coverageRationale === b.coverageRationale
  )
}
export function unchangedScenarioContent(a: Revision, b: Revision) {
  return (
    a.behavioralIntentHash === b.behavioralIntentHash &&
    a.enrichmentHash === b.enrichmentHash &&
    a.layoutHash === b.layoutHash
  )
}
export function carriedDecisionHash(carriedFromDecisionId: string, revision: Revision, context: Context) {
  return hashCanonical({
    carriedFromDecisionId,
    scenarioRevisionId: revision.scenarioRevisionId,
    behavioralIntentHash: revision.behavioralIntentHash,
    enrichmentHash: revision.enrichmentHash,
    layoutHash: revision.layoutHash,
    discoveryCompletionHash: context.discoveryCompletionHash,
    graphJson: context.graphJson,
    coverageRationale: context.coverageRationale,
  })
}
export function directDecisionHash(scenarioRevisionId: string, decision: string, feedback: string | null) {
  return hashCanonical({ scenarioRevisionId, decision, feedback })
}
