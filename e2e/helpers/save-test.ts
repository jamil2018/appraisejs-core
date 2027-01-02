import {
  builtInStepDefinitions,
  computeStepReferenceHash,
} from '../../packages/cucumber-runtime/src/step-definitions/index.ts'
import prisma from '../../src/config/db-config'

type StepInputs = Record<string, unknown>

export async function saveTest(targetProjectId: string, title: string, suiteId: string, steps: [string, StepInputs][]) {
  await prisma.testCase.create({
    data: {
      title,
      description: '',
      targetProjectId,
      TestSuite: { connect: { id: suiteId } },
      steps: {
        create: steps.map(([id, inputs], index) => {
          const definition = builtInStepDefinitions.find(item => item.identity.id === id)!
          const step = { id, version: '1', definitionHash: computeStepReferenceHash(definition) }
          const label = `${definition.intent.title} ${Object.values(inputs).at(-1)}`
          return {
            order: index + 1,
            label,
            gherkinStep: `${index ? 'Then' : 'Given'} ${label}`,
            icon: 'MOUSE' as const,
            invocationJson: JSON.stringify({ step, inputs }),
          }
        }),
      },
    },
  })
}
