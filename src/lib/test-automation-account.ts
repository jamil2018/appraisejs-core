import type { TestSuitePickerRow, TestSuiteSelection } from '@/types/test-suite-picker'

export function needsAutomationAccount(json: string) {
  try {
    return JSON.parse(json)?.step?.id === 'browser.forms.fill.configured.credential'
  } catch {
    return false
  }
}
export function selectedCredentialCase(suites: TestSuitePickerRow[], chosen: TestSuiteSelection[], tags: string[]) {
  const selected = new Map(chosen.map(s => [s.testSuiteId, s]))
  for (const suite of suites) {
    const selection = selected.get(suite.id)
    const all = selection?.runAll || suite.tags.some(t => tags.includes(t.id))
    const item = suite.testCases.find(
      c =>
        (all || selection?.testCaseIds.includes(c.id) || c.tags.some(t => tags.includes(t.id))) &&
        c.steps.some(s => needsAutomationAccount(s.invocationJson)),
    )
    if (item) return item.id
  }
}
