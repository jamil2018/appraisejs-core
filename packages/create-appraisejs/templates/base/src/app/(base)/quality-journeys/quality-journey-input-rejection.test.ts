import { expect, it } from 'vitest'
import { copyUnstartedManagedJourneyBriefWithAssistantAction } from './[journeyId]/guided-copy-action'
import { checkScenarioPagesAction } from './quality-journey-actions'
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

it('returns unavailable previews for malformed reads before accessing the project or browser', async () => {
  for (const input of [{}, null, { journeyId: 'bad id', projectId: 'other' }]) {
    expect(await discovery.readJourneyBrowserPreviewAction(input)).toBeNull()
    expect(await checkScenarioPagesAction(input)).toEqual({ controls: [], issue: 'SCOPE', limitations: [] })
  }
})
