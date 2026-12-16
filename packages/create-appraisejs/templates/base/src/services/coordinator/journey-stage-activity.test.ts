import { expect, it } from 'vitest'

import { projectJourneyStageActivity } from './journey-stage-activity'

const at = (time: number) => new Date(time)

function command(stage: string, before: string, after: string, time: number) {
  return {
    id: after,
    commandId: after,
    eventType: 'COMMAND_FIXTURE',
    predecessorStateHash: before,
    successorStateHash: after,
    payloadJson: JSON.stringify({ successorStage: stage, successorStateHash: after }),
    createdAt: at(time),
  }
}

function operational(kind: string, state: string, time: number) {
  return {
    id: kind + state,
    commandId: null,
    eventType: 'OPERATIONAL_' + kind,
    predecessorStateHash: state,
    successorStateHash: state,
    payloadJson: '{}',
    createdAt: at(time),
  }
}

it.each([
  ['DISCOVERY', 'SCOUT'],
  ['SCENARIO_DESIGN', 'TEST_SCENARIO_DESIGNER'],
  ['AUTOMATION', 'AUTOMATOR'],
])('attributes pause, failure and resume to %s using durable work and event identity', (stage, role) => {
  const events = [
    command(stage, 'before', 'active', 1),
    operational('PAUSE', 'active', 2),
    operational('PAUSE', 'unbound', 3),
    operational('RESUME', 'active', 5),
  ]
  const attempts = [
    {
      id: 'failed-attempt',
      workItemId: 'owned',
      managedWorkerPoolDispatch: true,
      status: 'FAILED',
      startedAt: at(2),
      completedAt: at(4),
    },
  ]
  expect(projectJourneyStageActivity(events, attempts, [{ id: 'owned', role }])).toEqual([
    { id: 'active', stage, kind: 'entered', at: 1 },
    { id: 'PAUSEactive', stage, kind: 'paused', at: 2 },
    { id: 'failed-attempt', stage, kind: 'failed', at: 4 },
    { id: 'RESUMEactive', stage, kind: 'resumed', at: 5 },
  ])
})

it('keeps Design and its review together and records each real stage transition once', () => {
  expect(
    projectJourneyStageActivity(
      [
        command('DISCOVERY', 'start', 'inspection', 1),
        command('SCENARIO_DESIGN', 'inspection', 'design', 2),
        {
          ...operational('COMPLETE', 'design', 3),
          eventType: 'WORK_COMPLETED',
          successorStateHash: 'design-done',
        },
        command('SCENARIO_REVIEW', 'design-done', 'review', 4),
        command('AUTOMATION', 'review', 'preparation', 5),
        command('SCENARIO_DESIGN', 'preparation', 'new-design', 6),
      ],
      [],
      [],
    ).map(({ stage }) => stage),
  ).toEqual(['DISCOVERY', 'SCENARIO_DESIGN', 'AUTOMATION', 'SCENARIO_DESIGN'])
})

it('only logs a confirmed managed completion for its bound role', () => {
  const attempt = {
    id: 'finished',
    workItemId: 'one',
    managedWorkerPoolDispatch: true,
    status: 'COMPLETED',
    startedAt: at(1),
    completedAt: at(2),
  }
  expect(
    projectJourneyStageActivity(
      [],
      [
        attempt,
        { ...attempt, id: 'pending', completedAt: null },
        { ...attempt, id: 'external', managedWorkerPoolDispatch: false },
        { ...attempt, id: 'unknown', status: 'UNKNOWN' },
      ],
      [{ id: 'one', role: 'RESOURCE_EXPLORER' }],
    ),
  ).toEqual([{ id: 'finished', stage: 'DISCOVERY', kind: 'completed', at: 2, role: 'RESOURCE_EXPLORER' }])
})
