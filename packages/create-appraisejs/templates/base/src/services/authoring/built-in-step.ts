import { StepIcon } from '@prisma/client'

import { createAuthoredFlowNode, updateFlowInvocation } from '@/components/diagram/authored-flow-model'
import { ServiceError } from '@/services/shared/errors'
import { toStepDefinitionOption } from '@/services/step-definition/step-definition-option'
import { builtInStepDefinitions } from '../../../packages/cucumber-runtime/src/step-definitions/index.ts'

const icons: Partial<Record<string, StepIcon>> = {
  navigation: StepIcon.NAVIGATION,
  click: StepIcon.MOUSE,
  synchronization: StepIcon.WAIT,
}

/** One authored step for the test case writer, with the words a person reads instead of the step’s own sentence. */
export function builtInStep(id: string, words: string, inputs: Record<string, unknown>, order: number) {
  const definition = builtInStepDefinitions.find(item => item.identity.id === id && item.identity.version === '1')
  if (!definition) throw new ServiceError(`The built-in step ${id} is unavailable.`, 'INTERNAL')
  const option = toStepDefinitionOption(definition)
  const created = createAuthoredFlowNode(option)
  const [updated] = updateFlowInvocation(
    [{ nodeId: created.nodeId!, node: created }],
    created.nodeId!,
    option,
    inputs,
    words,
  )
  const node = updated!.node as typeof created
  const icon = option.keywordCompatibility.includes('Then')
    ? StepIcon.VALIDATION
    : (icons[option.groupId ?? ''] ?? StepIcon.INPUT)
  return { ...node, gherkinStep: node.gherkinStep ?? '', icon, order }
}
