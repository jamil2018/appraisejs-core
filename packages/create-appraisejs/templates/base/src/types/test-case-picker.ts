import type { Tag, TestCase, TestCaseStep } from '@prisma/client'

export type TestCasePickerRow = TestCase & {
  steps: Pick<TestCaseStep, 'id'>[]
  tags: Pick<Tag, 'id' | 'name'>[]
  outsideJourneys?: boolean
}
