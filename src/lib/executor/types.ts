import type { SpawnedProcess } from '@/lib/process/task-spawner'

export interface TestRunExecutionResult {
  process: SpawnedProcess
  redactReport?: (value: string) => string
  reportPath: string
}
