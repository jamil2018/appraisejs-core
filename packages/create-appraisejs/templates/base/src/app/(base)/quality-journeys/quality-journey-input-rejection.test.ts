import { expect, it } from 'vitest'
import { copyUnstartedManagedJourneyBriefWithAssistantAction } from './[journeyId]/guided-copy-action'
import * as discovery from './quality-journey-discovery-browser-actions'

it('rejects invalid discovery and copy requests before loading project or provider state', async () => {
  const actions = [
    copyUnstartedManagedJourneyBriefWithAssistantAction,
    ...Object.entries(discovery)
      .filter(([name]) => name !== 'readJourneyBrowserPreviewAction')
      .map(([, action]) => action),
  ]
  for (const action of actions) {
    for (const input of [{}, { journeyId: 'not an identifier', unexpected: 'private-marker' }]) {
      expect(await action(input), action.name).toEqual({
        status: 400,
        success: false,
        error: 'Invalid Journey request.',
      })
    }
  }
})
