/** The result of running an action with one example. */
export type ActionTry = {
  name: string
  passed: boolean
  durationMs: number
  comparisons?: Array<{ name: string; expected: string; actual: string; passed: boolean }>
  error?: string
  line?: number
  logs: string[]
  url?: string
  screenshot?: string
}
export type ActionChecks = { diagnostics: string[]; passed: boolean; tries: ActionTry[] }
