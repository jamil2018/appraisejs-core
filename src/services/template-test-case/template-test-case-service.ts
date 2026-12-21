import { stepInvocationSchema } from '../../../packages/cucumber-runtime/src/step-definitions/contracts'
import prisma from '@/config/db-config'
import { templateTestCaseSchema } from '@/constants/form-opts/template-test-case-form-opts'
import { ServiceError } from '@/services/shared/errors'
import { authoringEditVersion, throwIfStaleAuthoringUpdate } from '@/services/shared/authoring-edit-version'
import { flowBlockCreates, templateTestCaseStepCreates } from '@/services/shared/authored-step-persistence'
import { resolveReadyExactStepDefinitions } from '@/services/shared/step-invocation-validation'
import { Prisma } from '@prisma/client'
import type { TemplateTestCase } from '@prisma/client'
import type { z } from 'zod'

const templateTestCaseInclude = {
  steps: {
    include: {
      parameters: true,
    },
  },
  flowBlocks: {
    include: {
      nodes: true,
    },
  },
} as const

export type TemplateTestCaseDetail = Prisma.TemplateTestCaseGetPayload<{ include: typeof templateTestCaseInclude }>
type TemplateTestCaseInput = z.input<typeof templateTestCaseSchema>

export async function listTemplateTestCases(targetProjectId: string) {
  return prisma.templateTestCase.findMany({
    where: { targetProjectId, archivedAt: null },
    include: templateTestCaseInclude,
  })
}

export async function deleteTemplateTestCases(ids: string[], targetProjectId: string): Promise<void> {
  const refuseScope = (): never => {
    throw new ServiceError('Template test case deletion requires exact active project scope.', 'CONFLICT', 409)
  }
  if (
    !Array.isArray(ids) ||
    ids.length > 4096 ||
    ids.some(id => typeof id !== 'string' || !id || id.length > 256) ||
    typeof targetProjectId !== 'string' ||
    !targetProjectId ||
    targetProjectId.length > 256
  )
    refuseScope()
  const requested = Object.freeze([...new Set(ids)])
  if (!requested.length) return
  await prisma.$transaction(async tx => {
    const rows = await tx.templateTestCase.findMany({
      where: { id: { in: [...requested] } },
      select: { id: true, targetProjectId: true, archivedAt: true, collaborationManaged: true },
      take: requested.length + 1,
    })
    if (
      rows.length !== requested.length ||
      rows.some(row => !requested.includes(row.id) || row.targetProjectId !== targetProjectId || row.archivedAt)
    )
      refuseScope()
    if (rows.some(row => row.collaborationManaged))
      throw new ServiceError(
        'Collaboration-managed template test cases must be archived, not deleted.',
        'CONFLICT',
        409,
      )
    await tx.templateTestCaseStepParameter.deleteMany({
      where: {
        templateTestCaseStep: {
          templateTestCaseId: { in: [...requested] },
        },
      },
    })
    await tx.templateTestCaseStep.deleteMany({
      where: { templateTestCaseId: { in: [...requested] } },
    })
    await tx.templateTestCaseFlowBlock.deleteMany({
      where: { templateTestCaseId: { in: [...requested] } },
    })
    const result = await tx.templateTestCase.deleteMany({
      where: { id: { in: [...requested] }, targetProjectId, archivedAt: null, collaborationManaged: false },
    })
    if (result.count !== requested.length) refuseScope()
  })
}

function validatedTemplateTitle(input: unknown) {
  const title = templateTestCaseSchema.shape.title.safeParse(input)
  if (!title.success) throw new ServiceError('Title must be at least 3 characters', 'VALIDATION', 400)
  return title.data
}

async function validateStepInvocations(value: TemplateTestCaseInput) {
  const definitions = await resolveReadyExactStepDefinitions(value.steps)
  if (!definitions)
    throw new ServiceError('One or more Step Invocation references is not ready and exact', 'VALIDATION', 400)
  return definitions
}

function prepareTemplateTestCaseWrites(
  value: TemplateTestCaseInput,
  definitions: Awaited<ReturnType<typeof validateStepInvocations>>,
) {
  return {
    steps: templateTestCaseStepCreates(value.steps, definitions),
    flowBlocks: flowBlockCreates(value.flowBlocks),
  }
}

async function checkTemplateLocators(
  tx: Prisma.TransactionClient,
  targetProjectId: string,
  prepared: ReturnType<typeof prepareTemplateTestCaseWrites>,
  definitions: Awaited<ReturnType<typeof validateStepInvocations>>,
) {
  const ids = new Set<string>()
  const refuse = () => new ServiceError('Select active locators from this project.', 'VALIDATION', 400)
  // Inspect the exact serialized invocation and the editable parameter defaults independently.
  for (const [index, step] of prepared.steps.entries()) {
    const { inputs } = stepInvocationSchema.parse(JSON.parse(step.invocationJson))
    for (const field of definitions[index].inputs) {
      if (field.type !== 'locator') continue
      const id = Object.hasOwn(inputs, field.name) ? inputs[field.name] : field.defaultValue
      if (id === undefined && !field.required) continue
      if (typeof id !== 'string' || !id.trim()) throw refuse()
      ids.add(id)
    }
    for (const parameter of step.parameters.create) {
      if (parameter.type === 'LOCATOR') ids.add(parameter.defaultValue)
    }
  }
  if (!ids.size) return
  const count = await tx.locator.count({ where: { id: { in: [...ids] }, targetProjectId, archivedAt: null } })
  if (count !== ids.size) throw refuse()
}

export async function createTemplateTestCase(
  value: TemplateTestCaseInput,
  targetProjectId: string,
): Promise<TemplateTestCase> {
  const title = validatedTemplateTitle(value.title)
  const definitions = await validateStepInvocations(value)
  const prepared = prepareTemplateTestCaseWrites(value, definitions)
  return prisma.$transaction(async tx => {
    await checkTemplateLocators(tx, targetProjectId, prepared, definitions)
    return tx.templateTestCase.create({
      data: {
        name: title,
        description: value.description ?? '',
        targetProjectId,
        steps: { create: prepared.steps },
        flowBlocks: { create: prepared.flowBlocks },
      },
    })
  })
}

export async function getTemplateTestCaseByIdOrThrow(
  id: string,
  targetProjectId: string,
): Promise<TemplateTestCaseDetail> {
  const templateTestCase = await prisma.templateTestCase.findFirst({
    where: { id, targetProjectId, archivedAt: null },
    include: templateTestCaseInclude,
  })
  if (!templateTestCase) {
    throw new ServiceError('Template test case not found', 'NOT_FOUND', 404)
  }
  return templateTestCase
}

export async function updateTemplateTestCase(
  id: string | undefined,
  value: TemplateTestCaseInput,
  targetProjectId: string,
  expectedUpdatedAt?: string,
): Promise<TemplateTestCase> {
  if (!id) {
    throw new ServiceError(
      "updateTemplateTestCase: 'id' parameter is required for updating a template test case.",
      'VALIDATION',
      400,
    )
  }
  const title = validatedTemplateTitle(value.title)
  const definitions = await validateStepInvocations(value)
  const prepared = prepareTemplateTestCaseWrites(value, definitions)

  return prisma.$transaction(async tx => {
    const current = await tx.templateTestCase.findFirst({
      where: { id, targetProjectId, archivedAt: null },
      select: { updatedAt: true },
    })
    if (!current) throw new ServiceError('Template test case not found', 'NOT_FOUND', 404)
    const editVersion = authoringEditVersion(current.updatedAt, expectedUpdatedAt)
    await checkTemplateLocators(tx, targetProjectId, prepared, definitions)
    const steps = await tx.templateTestCaseStep.findMany({ where: { templateTestCaseId: id }, select: { id: true } })
    const stepIds = steps.map(step => step.id)
    if (stepIds.length > 0) {
      await tx.templateTestCaseStepParameter.deleteMany({
        where: { templateTestCaseStep: { id: { in: stepIds } } },
      })
    }
    await tx.templateTestCaseStep.deleteMany({ where: { templateTestCaseId: id } })
    await tx.templateTestCaseFlowBlock.deleteMany({ where: { templateTestCaseId: id } })

    try {
      return await tx.templateTestCase.update({
        where: { id, ...(editVersion ? { targetProjectId, archivedAt: null, updatedAt: editVersion.expected } : {}) },
        data: {
          name: title,
          description: value.description ?? '',
          steps: { create: prepared.steps },
          flowBlocks: { create: prepared.flowBlocks },
          ...(editVersion ? { updatedAt: editVersion.next } : {}),
        },
        include: { steps: true },
      })
    } catch (error) {
      throwIfStaleAuthoringUpdate(error)
    }
  })
}
