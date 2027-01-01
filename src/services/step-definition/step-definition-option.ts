import type { StepDefinitionOption } from '@/types/step-definition-option'
import {
  computeStepReferenceHash,
  type StepDefinition,
} from '../../../packages/cucumber-runtime/src/step-definitions/contracts.ts'

export function toStepDefinitionOption(definition: StepDefinition): StepDefinitionOption {
  return {
    reference: {
      id: definition.identity.id,
      version: definition.identity.version,
      definitionHash: computeStepReferenceHash(definition),
    },
    title: definition.intent.title,
    description: definition.intent.description,
    signature: definition.human.signature,
    keywordCompatibility: definition.human.keywordCompatibility,
    groupId: definition.human.groupId,
    sourceOwned: definition.provenance.creationMethod === 'built-in-source',
    outputs: definition.outputs.map(({ name, type, description }) => ({ name, type, description })),
    inputs: definition.inputs.map(input => ({
      name: input.name,
      type: input.type,
      required: input.required,
      ...(input.defaultValue === undefined ? {} : { defaultValue: input.defaultValue }),
    })),
  }
}
