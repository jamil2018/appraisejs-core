import { defaultOperationDefinitions } from '@/lib/operation-catalog/default-operation-registry'
import { ServiceError } from '@/services/shared/errors'
import type { StepInvocation } from '../../../packages/cucumber-runtime/src/step-definitions/contracts'

const operations = new Map(
  defaultOperationDefinitions.map(operation => [`${operation.id}@${operation.version}`, operation]),
)

/** Only reason about a known built-in prefix. Custom compositions can establish their own page. */
export function checkAuthoredPageSetup(steps: Pick<StepInvocation['step'], 'id' | 'version'>[]) {
  for (const step of steps) {
    const operation = operations.get(`${step.id}@${step.version}`)
    if (!operation || operation.pageContext === 'establishes') return
    if (
      operation.id === 'browser.browser.state.navigate.to.stored.url' ||
      operation.id === 'browser.structured.operations.run.structured.page.operation' ||
      operation.id === 'browser.tabs.frames.dialogs.switch.browser.tab'
    )
      return
    if (
      operation.pageContext === 'requires' ||
      operation.inputs.some(input => input.type === 'locator' && input.required)
    )
      throw new ServiceError(
        `Open the environment or navigate to a URL before “${operation.title}” in this test case.`,
        'VALIDATION',
        400,
      )
  }
}
