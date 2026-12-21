import { describe, expect, it, vi } from 'vitest'
import {
  createTemplateTestCase,
  deleteTemplateTestCases,
  getTemplateTestCaseByIdOrThrow,
  updateTemplateTestCase,
} from './template-test-case-service'

vi.mock('@/config/db-config', () => ({
  default: {
    templateTestCase: {
      findFirst: vi.fn(),
      create: vi.fn(),
    },
    stepDefinition: { findMany: vi.fn() },
    $transaction: vi.fn(),
  },
}))

import prisma from '@/config/db-config'

describe('getTemplateTestCaseByIdOrThrow', () => {
  it('throws when template test case is missing', async () => {
    vi.mocked(prisma.templateTestCase.findFirst).mockResolvedValue(null)
    await expect(getTemplateTestCaseByIdOrThrow('missing', 'project-1')).rejects.toMatchObject({
      message: 'Template test case not found',
      statusCode: 404,
    })
  })
})

describe('deleteTemplateTestCases', () => {
  it('does not destructively delete collaboration-managed template test cases', async () => {
    vi.clearAllMocks()
    const tx = {
      templateTestCase: {
        findMany: vi
          .fn()
          .mockResolvedValue([
            { id: 'template-1', targetProjectId: 'project-1', archivedAt: null, collaborationManaged: true },
          ]),
        deleteMany: vi.fn(),
      },
      templateTestCaseStepParameter: { deleteMany: vi.fn() },
      templateTestCaseStep: { deleteMany: vi.fn() },
      templateTestCaseFlowBlock: { deleteMany: vi.fn() },
    }
    vi.mocked(prisma.$transaction).mockImplementationOnce(async callback => callback(tx as never) as never)

    await expect(deleteTemplateTestCases(['template-1'], 'project-1')).rejects.toMatchObject({ statusCode: 409 })
    expect(tx.templateTestCaseStepParameter.deleteMany).not.toHaveBeenCalled()
    expect(tx.templateTestCaseStep.deleteMany).not.toHaveBeenCalled()
    expect(tx.templateTestCaseFlowBlock.deleteMany).not.toHaveBeenCalled()
    expect(tx.templateTestCase.deleteMany).not.toHaveBeenCalled()
  })
})

describe('createTemplateTestCase mutation boundary', () => {
  it('does not create a template test case for an invalid Step Invocation', async () => {
    await expect(
      createTemplateTestCase(
        {
          title: 'Invalid template invocation',
          flowBlocks: [],
          steps: [
            {
              gherkinStep: 'Given invalid metadata',
              label: 'Invalid metadata',
              icon: 'MOUSE',
              parameters: [],
              order: 0,
              invocation: {},
            },
          ],
        } as never,
        'project-1',
      ),
    ).rejects.toThrow()

    expect(prisma.templateTestCase.create).not.toHaveBeenCalled()
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })
})

describe('case-template edit version', () => {
  it('leaves child steps untouched when the displayed edit version is stale', async () => {
    const tx = {
      templateTestCase: {
        findFirst: vi.fn().mockResolvedValue({ updatedAt: new Date('2026-01-01T00:00:00.001Z') }),
        update: vi.fn(),
      },
      templateTestCaseStep: { findMany: vi.fn(), deleteMany: vi.fn() },
      templateTestCaseStepParameter: { deleteMany: vi.fn() },
      templateTestCaseFlowBlock: { deleteMany: vi.fn() },
    }
    vi.mocked(prisma.stepDefinition.findMany).mockResolvedValueOnce([])
    vi.mocked(prisma.$transaction).mockImplementationOnce(async callback => callback(tx as never) as never)
    await expect(
      updateTemplateTestCase(
        'template-1',
        { title: 'Changed', steps: [], flowBlocks: [] },
        'project-1',
        '2026-01-01T00:00:00.000Z',
      ),
    ).rejects.toMatchObject({ code: 'CONFLICT', statusCode: 409 })
    expect(tx.templateTestCaseStep.findMany).not.toHaveBeenCalled()
    expect(tx.templateTestCaseStep.deleteMany).not.toHaveBeenCalled()
    expect(tx.templateTestCase.update).not.toHaveBeenCalled()
  })
})

it.each(['   ', ' a ', '\t\n', '\u00a0\u3000 ', 42, undefined])(
  'refuses invalid title %j before any write',
  async title => {
    vi.clearAllMocks()
    const value = { title, steps: [], flowBlocks: [] } as never
    await expect(createTemplateTestCase(value, 'p')).rejects.toMatchObject({ statusCode: 400 })
    await expect(updateTemplateTestCase('t', value, 'p')).rejects.toMatchObject({ statusCode: 400 })
    expect(prisma.templateTestCase.create).not.toHaveBeenCalled()
    expect(prisma.$transaction).not.toHaveBeenCalled()
  },
)
