// @vitest-environment jsdom

import { render, screen } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  project: vi.fn(),
  resolve: vi.fn(),
}))

vi.mock('@/config/db-config', () => ({ default: {} }))
vi.mock('@/lib/active-project', () => ({ requireActiveProjectForMutation: mocks.project }))
vi.mock('@/services/step-definition/step-definition-registry-service', () => ({
  StepDefinitionRegistryService: vi.fn(function Registry() {}),
}))
vi.mock('./published-receipt-helpers', async importOriginal => ({
  ...(await importOriginal<typeof import('./published-receipt-helpers')>()),
  resolvePublishedReceipt: mocks.resolve,
}))

import PublishedReceiptPage from './page'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.project.mockResolvedValue({ id: 'project-a' })
  mocks.resolve.mockResolvedValue({ id: 'custom.greeting', version: '1', signature: 'I greet' })
})

it('keeps the project on all publication handoff links', async () => {
  render(
    await PublishedReceiptPage({
      searchParams: Promise.resolve({
        id: 'custom.greeting',
        version: '1',
        definitionHash: `sha256:${'a'.repeat(64)}`,
        project: 'project-a',
      }),
    }),
  )
  expect(mocks.project).toHaveBeenCalledWith('project-a')
  expect(screen.getByRole('link', { name: 'View in library' })).toHaveAttribute(
    'href',
    '/step-definitions?project=project-a',
  )
  expect(screen.getByRole('link', { name: 'Create another reusable step' })).toHaveAttribute(
    'href',
    '/step-definitions/create?project=project-a',
  )
  expect(screen.getByRole('link', { name: 'Use in a test case' })).toHaveAttribute(
    'href',
    '/test-cases?project=project-a',
  )
})
