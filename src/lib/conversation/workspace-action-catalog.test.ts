import { expect, it } from 'vitest'
import {
  recognizeWorkspaceAction,
  unsupportedWorkspaceCommand,
  workspaceActionCatalog,
} from './workspace-action-catalog'

it('keeps each example tied to its declared action and validated parameters', () => {
  for (const [id, entry] of Object.entries(workspaceActionCatalog)) {
    const action = recognizeWorkspaceAction(entry.example)
    expect(action?.id).toBe(id)
    expect(entry.parameters.safeParse(action && 'parameters' in action ? action.parameters : undefined).success).toBe(
      true,
    )
  }
  expect(workspaceActionCatalog.HISTORICAL_RERUN.parameters.safeParse({ query: 'a', execute: true }).success).toBe(
    false,
  )
  expect(workspaceActionCatalog.RUN_OUTCOMES.parameters.safeParse({ days: 7, projectId: 'foreign' }).success).toBe(
    false,
  )
})

it('distinguishes the ordinary editor from an exact suite commit', () => {
  expect(recognizeWorkspaceAction('Create a test suite named “Checkout & refund”')).toEqual({
    id: 'SUITE_EDITOR',
    parameters: { title: 'Checkout & refund' },
  })
  expect(recognizeWorkspaceAction('Create a test suite named Checkout smoke')).toEqual({
    id: 'SUITE_EDITOR',
    parameters: { title: 'Checkout smoke' },
  })
  expect(recognizeWorkspaceAction('Create a test suite named “Checkout smoke” in module “Checkout”')?.id).toBe(
    'CREATE_EXACT_SUITE',
  )
  expect(recognizeWorkspaceAction('How should I create a test suite named “Checkout smoke”?')?.id).toBe('GUIDANCE')
})

it('clarifies scope, window and nonunique references before lookup', () => {
  for (const text of [
    'Show run stats for another project',
    'Create a module in project Billing',
    'Find test cases across both projects',
    'Show run outcomes over the last 30 days',
    'Rerun approved check named Checkout or Login',
    'Rerun approved check in project B',
  ]) {
    expect(recognizeWorkspaceAction(text)?.id).toBe('GUIDANCE')
  }
  expect(recognizeWorkspaceAction('Show run outcomes for the past 7 days')).toEqual({
    id: 'RUN_OUTCOMES',
    parameters: { days: 7 },
  })
  expect(recognizeWorkspaceAction('How do I rerun an approved check?')?.id).toBe('GUIDANCE')
})

it('offers discoverable examples and a fallback for unsupported effects', () => {
  expect(recognizeWorkspaceAction('What can you do?')).toMatchObject({
    id: 'GUIDANCE',
    content: expect.stringContaining('Rerun approved check'),
  })
  expect(unsupportedWorkspaceCommand('Delete all environments')?.content).toContain('workspace screen')
  expect(unsupportedWorkspaceCommand('How should I delete an environment?')).toBeUndefined()
})

it('accepts an attached run or a single explicit reference for a status read', () => {
  for (const [phrase, query] of [
    ['What happened to this run?', ''],
    ['Please what happened to the test run named “Checkout and refund”?', 'Checkout and refund'],
    ['What happened to run id abc-123?', 'abc-123'],
    ['What happened to run abc-123?', 'abc-123'],
  ]) {
    expect(recognizeWorkspaceAction(phrase)).toEqual({ id: 'RUN_STATUS', parameters: { query } })
  }
  for (const phrase of [
    'What happened to run named A or B?',
    'What happened to this run in another project?',
    'What happened to run named?',
    'What happened to run "unfinished?',
  ])
    expect(recognizeWorkspaceAction(phrase)?.id).toBe('GUIDANCE')
  expect(recognizeWorkspaceAction('How should I investigate what happened to this run?')).toBeUndefined()
  expect(workspaceActionCatalog.RUN_STATUS.parameters.safeParse({ query: '', projectId: 'foreign' }).success).toBe(
    false,
  )
})

it('keeps failure reads and requests for frozen scope review distinct from permission', () => {
  for (const [phrase, id, query, queryKind] of [
    ['Find recent failures in this project', 'RECENT_FAILURES', undefined],
    ['Why did that check fail?', 'EXPLAIN_FAILURE', ''],
    ['Why did this fail?', 'EXPLAIN_FAILURE', ''],
    ['Why did run named “Guest checkout” fail?', 'EXPLAIN_FAILURE', 'Guest checkout', 'TEST_RUN'],
    ['Explain step abcd', 'EXPLAIN_FAILURE', 'abcd', 'REPORT_STEP'],
    ['Rerun that check', 'REVIEW_CHECK_RERUN', ''],
    ['Rerun', 'REVIEW_CHECK_RERUN', ''],
    ['Rerun it.', 'REVIEW_CHECK_RERUN', ''],
    ['Run the test again', 'REVIEW_CHECK_RERUN', ''],
    ['Rerun failed check "Cart checkout"', 'REVIEW_CHECK_RERUN', 'Cart checkout'],
    ['What happened to the rerun of run abc?', 'RERUN_OUTCOME', 'abc', 'TEST_RUN'],
    ['How did the rerun go?', 'RERUN_OUTCOME', ''],
  ] as const)
    expect(recognizeWorkspaceAction(phrase)).toEqual({
      id,
      parameters: query === undefined ? {} : { query, ...(queryKind && { queryKind }) },
    })
  expect(recognizeWorkspaceAction('Explain failure for run A or B')?.id).toBe('GUIDANCE')
  expect(recognizeWorkspaceAction('Show recent failures from another project')?.id).toBe('GUIDANCE')
  expect(recognizeWorkspaceAction('How should I rerun that check?')).toBeUndefined()
  expect(recognizeWorkspaceAction('Why did it fail? Then run it again.')).toBeUndefined()
  expect(recognizeWorkspaceAction('Yes')).toBeUndefined()
  expect(workspaceActionCatalog.REVIEW_CHECK_RERUN.parameters.safeParse({ query: '', allow: true }).success).toBe(false)
})

it('opens native collection and editor routes for all eight authoring entities', async () => {
  const { editableKinds } = await import('./entity-command')
  const { workspaceRecordPlural, workspaceRecordLabel, workspaceRecordHref } = await import('./workspace-records')
  for (const kind of editableKinds) {
    const plural = workspaceRecordPlural(kind)
    const name = workspaceRecordLabel(kind)
    expect(recognizeWorkspaceAction('Open ' + plural)).toEqual({ id: 'OPEN_COLLECTION', parameters: { kind } })
    expect(recognizeWorkspaceAction('Create a ' + name)?.id).toBe(
      kind === 'TEST_SUITE' ? 'SUITE_EDITOR' : 'OPEN_CREATE_EDITOR',
    )
    expect(recognizeWorkspaceAction('Edit ' + name + ' named “Staging”')).toEqual({
      id: 'LOOK_UP_ENTITY',
      parameters: { kind, match: 'name', query: 'Staging' },
    })
    const base = workspaceRecordHref('project-a', { kind, destination: 'list', id: 'project-a', title: plural }).split(
      '?',
    )[0]
    expect(workspaceRecordHref('project-a', { kind, id: 'abc', title: 'Staging' })).toBe(
      base + '/modify/abc?project=project-a',
    )
    expect(workspaceRecordHref('project-a', { kind, id: 'project-a', destination: 'create', title: name })).toBe(
      base + '/create?project=project-a',
    )
  }
  expect(recognizeWorkspaceAction('Edit locator id a')).toEqual({
    id: 'LOOK_UP_ENTITY',
    parameters: { kind: 'LOCATOR', match: 'id', query: 'a' },
  })
  for (const input of [
    'Edit locator',
    'Edit locator named A or B',
    'Edit locator in another project',
    'Edit locator id A and B',
  ])
    expect(recognizeWorkspaceAction(input)?.id).toBe('GUIDANCE')
})

it('routes the owner’s count and suite requests to their scoped app commands', () => {
  expect(recognizeWorkspaceAction('how many test scenarios we currently have available?')).toEqual({
    id: 'COUNT_SCENARIOS',
    parameters: {},
  })
  expect(workspaceActionCatalog.COUNT_SCENARIOS.parameters.safeParse({ projectId: 'foreign' }).success).toBe(false)
  expect(recognizeWorkspaceAction('create a checkout suite')).toEqual({
    id: 'SUITE_EDITOR',
    parameters: { title: 'checkout' },
  })
})
