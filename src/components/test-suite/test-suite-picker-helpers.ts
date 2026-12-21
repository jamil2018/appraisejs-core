import { getFilterTags } from '@/lib/tag-filters'
import type { TestSuitePickerRow, TestSuiteSelection } from '@/types/test-suite-picker'

export type DraftSelectionMap = Record<string, TestSuiteSelection>

export function createDraftSelections(selectedSuites: TestSuiteSelection[]): DraftSelectionMap {
  return selectedSuites.reduce<DraftSelectionMap>((acc, selection) => {
    acc[selection.testSuiteId] = {
      testSuiteId: selection.testSuiteId,
      runAll: selection.runAll,
      testCaseIds: selection.testCaseIds,
    }
    return acc
  }, {})
}

export function normalizeSuiteSelection(
  testSuite: TestSuitePickerRow,
  selection: TestSuiteSelection,
): TestSuiteSelection | null {
  const childIds = testSuite.testCases.map(testCase => testCase.id)

  if (childIds.length === 0) {
    return null
  }

  if (selection.runAll) {
    return {
      testSuiteId: testSuite.id,
      runAll: true,
      testCaseIds: [],
    }
  }

  const selectedChildIds = [...new Set(selection.testCaseIds.filter(testCaseId => childIds.includes(testCaseId)))]
  if (selectedChildIds.length === 0) {
    return null
  }

  return {
    testSuiteId: testSuite.id,
    runAll: false,
    testCaseIds: selectedChildIds,
  }
}

export function applySuiteCheckboxSelection(
  current: DraftSelectionMap,
  testSuite: TestSuitePickerRow,
  checked: boolean,
): DraftSelectionMap {
  const next = { ...current }

  if (!checked) {
    delete next[testSuite.id]
    return next
  }

  next[testSuite.id] = {
    testSuiteId: testSuite.id,
    runAll: true,
    testCaseIds: [],
  }

  return next
}

export function applyChildCheckboxSelection(
  current: DraftSelectionMap,
  testSuite: TestSuitePickerRow,
  testCaseId: string,
  checked: boolean,
): DraftSelectionMap {
  const childIds = testSuite.testCases.map(testCase => testCase.id)
  const currentSelection = current[testSuite.id]
  const nextSelectedIds = new Set(currentSelection?.runAll ? childIds : (currentSelection?.testCaseIds ?? []))

  if (checked) {
    nextSelectedIds.add(testCaseId)
  } else {
    nextSelectedIds.delete(testCaseId)
  }

  const next = { ...current }

  if (nextSelectedIds.size === 0) {
    delete next[testSuite.id]
    return next
  }

  next[testSuite.id] = {
    testSuiteId: testSuite.id,
    runAll: false,
    testCaseIds: Array.from(nextSelectedIds),
  }

  return next
}

export function buildNormalizedSelectionsFromDraft(
  testSuites: TestSuitePickerRow[],
  draftSelections: DraftSelectionMap,
): TestSuiteSelection[] {
  const available = new Map(testSuites.map(testSuite => [testSuite.id, testSuite]))
  return Object.values(draftSelections).flatMap(selection => {
    const suite = available.get(selection.testSuiteId)
    // Preserve stale selections for the server to refuse. Dropping them here
    // can silently narrow a user's requested run when suite data changes.
    if (
      !suite ||
      (!selection.runAll && selection.testCaseIds.some(id => !suite.testCases.some(item => item.id === id)))
    )
      return [selection]
    const normalized = normalizeSuiteSelection(suite, selection)
    return normalized ? [normalized] : [selection]
  })
}

export function suiteMatchesQuery(testSuite: TestSuitePickerRow, query: string): boolean {
  if (!query) {
    return true
  }

  const normalizedQuery = query.toLowerCase()
  const searchableText = [
    testSuite.name,
    testSuite.description ?? '',
    testSuite.module.name,
    ...getFilterTags(testSuite.tags).map(tag => tag.name),
    ...testSuite.testCases.flatMap(testCase => [
      testCase.title,
      testCase.description ?? '',
      ...getFilterTags(testCase.tags).map(tag => tag.name),
    ]),
  ]
    .join(' ')
    .toLowerCase()

  return searchableText.includes(normalizedQuery)
}
