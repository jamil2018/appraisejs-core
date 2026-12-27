import { describe, expect, it } from 'vitest'

import {
  coordinatorOperationRegistry,
  createCoordinatorOperationRegistry,
  type CoordinatorMethod,
} from './coordinator-operation-registry'

describe('coordinator operation registry', () => {
  it.each([
    ['GET', ['diagnostic'], 'diagnostic'],
    ['GET', ['quality', 'journeys', 'journey-1', 'analysis'], 'quality-read'],
    ['GET', ['step-definitions', 'search'], 'step-definitions-read'],
    ['GET', ['workspace', 'records'], 'workspace-records-read'],
    ['GET', ['environments'], 'environment-read'],
    ['POST', ['diagnostic', 'preflight'], 'diagnostic-preflight-write'],
    ['POST', ['quality', 'journeys', 'journey-1', 'analysis', 'update'], 'quality-write'],
    ['POST', ['environments', 'ensure'], 'environment-write'],
    ['POST', ['locators', 'ensure'], 'locator-write'],
    ['POST', ['step-definitions', 'drafts'], 'step-definitions-write'],
    [
      'POST',
      ['step-definitions', 'drafts', '7aee2494-01ac-45c4-ada7-528eaba27fe1', 'update'],
      'step-definitions-write',
    ],
  ] satisfies Array<[CoordinatorMethod, string[], string]>)('resolves %s /%s', (method, operation, expected) => {
    expect(coordinatorOperationRegistry.resolve(method, operation)).toBe(expected)
  })

  it.each([
    ['GET', []],
    ['POST', ['step-definitions', 'drafts', 'draft-1', 'publish']],
    ['GET', ['providers']],
    ['POST', ['diagnostic']],
    ['POST', ['unknown-surface', 'run-1']],
    ['PUT', ['quality', 'journeys', 'journey-1']],
  ] satisfies Array<[CoordinatorMethod, string[]]>)('fails closed for %s /%s', (method, operation) => {
    expect(() => coordinatorOperationRegistry.resolve(method, operation)).toThrow('Coordinator API operation not found')
  })

  it('rejects duplicate method and path patterns', () => {
    expect(() =>
      createCoordinatorOperationRegistry([
        { id: 'first', method: 'GET', pattern: ['quality'] },
        { id: 'second', method: 'GET', pattern: ['quality'] },
      ]),
    ).toThrow('Duplicate coordinator operation pattern')
  })
})
