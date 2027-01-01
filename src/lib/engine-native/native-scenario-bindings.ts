// All three fields change execution beyond the saved, ordered step list.
// Consumers that can represent only flat steps must reject such a projection.
export const nativeScenarioBindingSelect = {
  nativeFlowJson: true,
  nativeSessionResourceJson: true,
  nativeApiClientResourceJson: true,
} as const

export function hasNativeScenarioBindings(
  scenario: Partial<Record<keyof typeof nativeScenarioBindingSelect, string | null>>,
) {
  return (
    scenario.nativeFlowJson != null ||
    scenario.nativeSessionResourceJson != null ||
    scenario.nativeApiClientResourceJson != null
  )
}
