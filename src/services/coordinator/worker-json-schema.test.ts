import { createHash } from 'node:crypto'
import { expect, it } from 'vitest'
import { appManagedAnalysisDefinitions } from './app-managed-analysis-contract'
import { appManagedDiscoveryDefinitions } from './app-managed-discovery-contract'
import {
  appManagedScenarioAutomationDefinitions,
  appManagedScenarioAutomationPromptTool,
} from './app-managed-scenario-automation-contract'
import { appManagedTriageDefinitions, appManagedTriageOutputSchema } from './app-managed-triage-contract'
import { zodToJsonSchema } from './worker-json-schema'

// Remove only the two reviewed extensions before comparing pre-migration fingerprints.
it('pins worker fingerprints including search cases, Scout feature mapping and review flags and checks legacy selector and repository extensions', () => {
  const contracts = {
    analysis: appManagedAnalysisDefinitions,
    discovery: appManagedDiscoveryDefinitions,
    scenarioAutomation: appManagedScenarioAutomationDefinitions,
    designer: appManagedScenarioAutomationPromptTool('TEST_SCENARIO_DESIGNER'),
    automator: appManagedScenarioAutomationPromptTool('AUTOMATOR'),
    triage: appManagedTriageDefinitions,
    output: zodToJsonSchema(appManagedTriageOutputSchema),
  }
  const serialized = Object.fromEntries(
    Object.entries(contracts).map(([name, value]) => {
      const dataFields: unknown[] = []
      const baseline = JSON.stringify(value, (key, item) => {
        if (key !== 'repositoryTestData') return item
        dataFields.push(item)
        return undefined
      })
      if (name === 'designer' || name === 'scenarioAutomation') {
        expect(dataFields).toHaveLength(1)
        expect(dataFields[0]).toMatchObject({
          anyOf: [
            { properties: { mode: { const: 'fixed' } } },
            { properties: { mode: { const: 'live' }, referencePath: { type: 'string' } } },
          ],
        })
      } else expect(dataFields).toHaveLength(0)
      return [name, baseline]
    }),
  )
  const nativePattern = '"pattern":"^(?:css=|selenium-text=)"'
  const legacyPattern = '"pattern":"^css="'
  for (const [name, value] of Object.entries(serialized)) {
    if (name === 'scenarioAutomation' || name === 'automator') {
      expect(value.split(nativePattern)).toHaveLength(2)
    } else {
      expect(value).not.toContain(nativePattern)
    }
  }
  const hash = (value: string) => createHash('sha256').update(value).digest('hex')
  expect(hash(serialized.scenarioAutomation)).toBe('4fab744b6ca029d7ff315a9a1b30b93c2e2b952dc6c60b648e4baa07df3d99cc')
  expect(hash(serialized.automator)).toBe('881bec6c943b2db353ba37c4cdbfc71f8b54a99cfa4a4fed9b853697baa48dc8')
  const searchExtensions = '"WORD","WORD_PAIR","WORD_SPACE","DEHYPHENATED",'
  expect(serialized.analysis).toContain(searchExtensions)
  expect(hash(serialized.analysis.replace(searchExtensions, ''))).toBe(
    'bede48cdddf826739682d98058ced86c5203ddcc503a1c0c02a9209cdb074660',
  )
  for (const field of ['featureMap', 'equivalentBehaviors', 'reviewKnowledgeIds'])
    expect(serialized.discovery).toContain(JSON.stringify(field))
  const hashes = Object.entries(serialized).map(([name, value]) => [
    name,
    hash(value.replace(nativePattern, legacyPattern)),
  ])
  expect(Object.fromEntries(hashes)).toEqual({
    analysis: '8a0037a56df51f3366e24d4072371cbd61c3b90c0011beecaacfc946d80c45cf',
    discovery: '2cb07c2960aaaed0b487682350ee7136fd8f13f0ea731f89f48388bf2b57b574',
    scenarioAutomation: '0fb364a6fbe932ba6d5436fdc77d1e919b6e4d3bc8d7ab20f14247c8127fa475',
    designer: '5ee9b69b4d81e477189cb5e3af285a5e19a26ed3dff05183804850a7f1715e8b',
    automator: '273d1e0058b19e4b4d7b9c7c9e478eca983def5c8d4a0ecb1d3a5c95e98b636b',
    triage: '4b805d8d240aa592faec9226ddfbd2686b0d157839234e881eb82e5453a1d684',
    output: '3960f12191ecdfd9841f49d0e59d7d8145d1e711f96b52834fbfdebab5e8c524',
  })
})
