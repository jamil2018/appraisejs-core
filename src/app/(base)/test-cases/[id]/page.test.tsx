// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { builtInStepDefinitions } from '../../../../../packages/cucumber-runtime/src/step-definitions/builtins'
import { toStepDefinitionOption } from '@/services/step-definition/step-definition-option'
import { ServiceError } from '@/services/shared/errors'
import TestCaseDetailPage from './page'

const { readCase, suites, lineage } = vi.hoisted(() => ({ readCase: vi.fn(), suites: vi.fn(), lineage: vi.fn() }))
vi.mock('@/config/db-config', () => ({
  default: {
    module: {
      findMany: async () => [
        { id: 'root', name: 'Store', parentId: null },
        { id: 'module', name: 'Orders', parentId: 'root' },
      ],
    },
    testSuite: { findMany: suites },
  },
}))
vi.mock('@/lib/active-project', () => ({ requireActiveProject: async () => ({ id: 'shop' }) }))
vi.mock('@/services/test-case/test-case-service', () => ({ getTestCaseByIdOrThrow: readCase }))
vi.mock('@/services/test-case/saved-scenario-lineage', () => ({ readSavedScenarioLineage: lineage }))
vi.mock('@/services/test-case/locator-names', () => ({ readLocatorNames: async () => new Map() }))
vi.mock('@/services/coordinator/quality-journey-shared-resource-guard-service', () => ({
  hasTestCaseEditCoverage: async () => false,
  isOutsideJourneys: async () => false,
}))
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('missing')
  },
}))

const request = () =>
  TestCaseDetailPage({
    params: Promise.resolve({ id: 'case' }),
    searchParams: Promise.resolve({ project: 'shop', back: '/authoring?project=other' }),
  })
it('keeps a locked scenario inspectable in its project, with ordered bindings and no mutation controls', async () => {
  const step = toStepDefinitionOption(
    builtInStepDefinitions.find(item => item.identity.id === 'browser.navigation.goto')!,
  ).reference
  readCase.mockResolvedValueOnce({
    id: 'case',
    title: 'Receipt',
    testSuiteIds: ['suite'],
    steps: [1, 0].map(order => ({
      id: 'step' + order,
      order,
      label: 'Open',
      gherkinStep: 'Open page',
      invocationJson: JSON.stringify({ step, inputs: { url: '/page-' + order } }),
    })),
  })
  suites.mockResolvedValueOnce([{ id: 'suite', name: 'History', module: { id: 'module', name: 'Orders' } }])
  lineage.mockResolvedValueOnce({
    revisionId: 'r1',
    approvedSteps: ['open', 'open'],
    source: { testRunId: 'run', target: 'playwright', hash: 'hash' },
  })
  render(await request())
  expect(readCase).toHaveBeenCalledWith('case', 'shop')
  expect(suites).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({
        targetProjectId: 'shop',
        module: { targetProjectId: 'shop', archivedAt: null },
      }),
    }),
  )
  expect(screen.getByRole('status')).toHaveTextContent('Read-only')
  expect(screen.queryByRole('link', { name: /Edit test scenario|Duplicate as draft|Back to Authoring/ })).toBeNull()
  expect(screen.getByRole('link', { name: 'View flow' })).toHaveAttribute(
    'href',
    '/test-cases/case?project=shop&view=flow',
  )
  expect(screen.getByRole('link', { name: 'Store / Orders / History' })).toHaveAttribute(
    'href',
    '/authoring?project=shop&module=module&suite=suite&q=Receipt&preview=case',
  )
  expect(screen.getByRole('link', { name: /View verified/ })).toHaveAttribute(
    'href',
    '/test-runs/run?project=shop#native-source',
  )
  const actions = screen.getAllByRole('region', { name: 'Action function' })
  expect(actions[0]).toHaveTextContent('browser.navigation.goto(url: string)')
  expect(actions[0]).toHaveTextContent('/page-0')
  expect(actions[1]).toHaveTextContent('/page-1')
  expect(actions[1]).toHaveTextContent(step.definitionHash)
})

it('stops before resolving placements or evidence when the project does not own this case', async () => {
  vi.clearAllMocks()
  readCase.mockRejectedValueOnce(new ServiceError('Not found', 'NOT_FOUND', 404))
  await expect(request()).rejects.toThrow('missing')
  expect(suites).not.toHaveBeenCalled()
  expect(lineage).not.toHaveBeenCalled()
})
