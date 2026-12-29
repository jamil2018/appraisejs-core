'use client'

import { useCallback } from 'react'
import type { ActionResponseData } from '@/types/form/actionHandler'
import type { TestCase, TestRun, TestSuite } from '@prisma/client'
import { ListChecks, TestTubeDiagonal, TestTubes } from 'lucide-react'

import { getAllTestCasesAction } from '@/actions/test-case/test-case-actions'
import { getAllTestRunsAction } from '@/actions/test-run/test-run-actions'
import { getAllTestSuitesAction } from '@/actions/test-suite/test-suite-actions'

import { EntitySearchCommand } from './entity-search-command'
import type { SearchCommandMode } from './nav-command-helpers'

type NavCommandSearchProps = {
  projectId?: string
  commandMode: SearchCommandMode
  searchQuery: string
  onSelectRoute: (href: string) => void
}

function isTestSuiteRow(value: unknown): value is TestSuite {
  return typeof value === 'object' && value !== null && 'id' in value && 'name' in value
}

function isTestCaseRow(value: unknown): value is TestCase {
  return typeof value === 'object' && value !== null && 'id' in value && 'title' in value
}

function isTestRunRow(value: unknown): value is TestRun {
  return typeof value === 'object' && value !== null && 'id' in value && 'name' in value
}

function getTestSuiteRows(data: ActionResponseData | undefined): TestSuite[] {
  return Array.isArray(data) ? data.filter(isTestSuiteRow) : []
}

function getTestCaseRows(data: ActionResponseData | undefined): TestCase[] {
  return Array.isArray(data) ? data.filter(isTestCaseRow) : []
}

function getTestRunRows(data: ActionResponseData | undefined): TestRun[] {
  const rows = data && typeof data === 'object' && 'items' in data ? data.items : data
  return Array.isArray(rows) ? rows.filter(isTestRunRow) : []
}

export function NavCommandSearch({ commandMode, searchQuery, onSelectRoute, projectId }: NavCommandSearchProps) {
  const searchRuns = useCallback(
    () => getAllTestRunsAction(undefined, { q: searchQuery.trim() }, projectId),
    [projectId, searchQuery],
  )
  switch (commandMode) {
    case 'search-test-suite':
      return (
        <EntitySearchCommand
          searchQuery={searchQuery}
          entityName="Test Suite"
          fetchAction={getAllTestSuitesAction}
          getEntities={getTestSuiteRows}
          searchKey="name"
          icon={<TestTubes className="size-4" />}
          onSelect={testSuite => onSelectRoute(`/test-suites/modify/${testSuite.id}`)}
        />
      )
    case 'search-test-case':
      return (
        <EntitySearchCommand
          searchQuery={searchQuery}
          entityName="Test Scenario"
          fetchAction={getAllTestCasesAction}
          getEntities={getTestCaseRows}
          searchKey="title"
          icon={<TestTubeDiagonal className="size-4" />}
          onSelect={testCase => onSelectRoute(`/test-cases/modify/${testCase.id}`)}
        />
      )
    case 'search-test-run':
      return (
        <EntitySearchCommand
          searchQuery={searchQuery}
          entityName="Test Run"
          fetchAction={searchRuns}
          getEntities={getTestRunRows}
          searchKey="name"
          icon={<ListChecks className="size-4" />}
          onSelect={testRun => onSelectRoute(`/test-runs/${testRun.id}`)}
        />
      )
  }
}
