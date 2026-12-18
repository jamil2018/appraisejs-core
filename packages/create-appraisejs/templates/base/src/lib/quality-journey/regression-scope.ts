import type { QualityJourneyRequirement } from './requirement-values'

export type RegressionOption = {
  caseId: string
  module: string
  title: string
  scope: string
  commit: string
  path: string
  from: string[]
  to: string[]
}
export type RegressionPlan = { options: RegressionOption[]; notice?: string }
export const regressionRef = (line: string) => /^Regression \[(regression\.[a-f0-9]{24})\] /.exec(line)?.[1]

export function withRegressions(brief: QualityJourneyRequirement, selected: string[]) {
  const ordinary = brief.includedScope?.filter(line => !regressionRef(line)) ?? []
  const includedScope = [...ordinary, ...selected]
  if (!brief.includedScope && !includedScope.length) return brief
  const copy = { ...brief }
  if (includedScope.length || !brief.includedScope?.length) copy.includedScope = includedScope
  else delete copy.includedScope
  return copy
}
