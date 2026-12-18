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

// Compare the serialized draft-07 contracts to the pre-migration release.
// A changed hash requires reviewing the actual schema diff, including reference paths.
it('preserves the worker contracts and prompt fingerprints through the Zod migration', () => {
  const contracts = {
    analysis: appManagedAnalysisDefinitions,
    discovery: appManagedDiscoveryDefinitions,
    scenarioAutomation: appManagedScenarioAutomationDefinitions,
    designer: appManagedScenarioAutomationPromptTool('TEST_SCENARIO_DESIGNER'),
    automator: appManagedScenarioAutomationPromptTool('AUTOMATOR'),
    triage: appManagedTriageDefinitions,
    output: zodToJsonSchema(appManagedTriageOutputSchema),
  }
  const hashes = Object.entries(contracts).map(([name, value]) => [
    name,
    createHash('sha256').update(JSON.stringify(value)).digest('hex'),
  ])
  expect(Object.fromEntries(hashes)).toEqual({
    analysis: 'bede48cdddf826739682d98058ced86c5203ddcc503a1c0c02a9209cdb074660',
    discovery: '91b3b534ed089d7434fe7698c26725edacb67a61ec2ae8045d379ba943fbf615',
    scenarioAutomation: '0fb364a6fbe932ba6d5436fdc77d1e919b6e4d3bc8d7ab20f14247c8127fa475',
    designer: '5ee9b69b4d81e477189cb5e3af285a5e19a26ed3dff05183804850a7f1715e8b',
    automator: '273d1e0058b19e4b4d7b9c7c9e478eca983def5c8d4a0ecb1d3a5c95e98b636b',
    triage: '4b805d8d240aa592faec9226ddfbd2686b0d157839234e881eb82e5453a1d684',
    output: '3960f12191ecdfd9841f49d0e59d7d8145d1e711f96b52834fbfdebab5e8c524',
  })
})
