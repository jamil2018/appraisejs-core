import type { EngineNativePlan } from './artifact'
import { nativeSessionOperation as op, type NativeSessionResource } from './native-session-contract'

const identity = (ref: string) => ({
  ref,
  loginPath: '/login',
  submitPath: '/signin',
  successPath: '/account',
  usernameSelector: '#username',
  passwordSelector: '#password',
  submitSelector: '#submit',
  successSelector: '#role',
  usernameField: 'username',
  passwordField: 'password',
  cookieName: 'fixtureAuth',
  reuse: 'suite' as const,
})
export const alice: NativeSessionResource = { name: 'alice', identity: identity('ROLE_A') }
export const bob: NativeSessionResource = { name: 'bob', identity: identity('ROLE_B') }
const guest: NativeSessionResource = { name: 'guest' }
export function nativeSessionTestPlan() {
  const make = (id: string, operationId: string, inputs: Record<string, string | number | boolean | string[]>) => ({
    stepId: id,
    operationId,
    version: '1' as const,
    inputs,
    action: { id: operationId, version: '1', definitionHash: 'sha256:' + 'a'.repeat(64) },
  })
  const open = (name: string, tag: string) => make('open-' + tag, op.open, { session: name })
  const auth = (name: string, tag: string) => make('authenticate-' + tag, op.authenticate, { session: name })
  const change = (name: string, tag: string) => make('switch-' + tag, op.switch, { session: name })
  const close = (name: string, tag: string) => make('close-' + tag, op.close, { session: name })
  const role = (name: string, tag: string) =>
    make('check-' + tag, 'browser.assertions.text', { target: '#role', text: name })
  const cases = [
    {
      caseId: 'case-role-switch',
      scenarioRevisionId: 'revision-role-switch',
      title: 'Two independently authenticated roles and anonymous resource',
      sessions: [alice, bob, guest],
      steps: [
        open('alice', 'a'),
        auth('alice', 'a'),
        role('Role A', 'a'),
        open('bob', 'b'),
        auth('bob', 'b'),
        role('Role B', 'b'),
        change('alice', 'a'),
        role('Role A', 'again-a'),
        open('guest', 'guest'),
        make('guest-request', 'browser.navigation.goto', { url: '/account' }),
        role('Anonymous', 'guest'),
        close('guest', 'guest'),
        change('bob', 'b'),
        role('Role B', 'again-b'),
        close('alice', 'a'),
        role('Role B', 'after-close-a'),
      ],
    },
    {
      caseId: 'case-reuse',
      scenarioRevisionId: 'revision-reuse',
      title: 'Fresh contexts reuse explicitly reviewed suite authentication',
      sessions: [alice, bob],
      steps: [
        open('alice', 'reuse-a'),
        auth('alice', 'reuse-a'),
        role('Role A', 'reuse-a'),
        open('bob', 'reuse-b'),
        auth('bob', 'reuse-b'),
        role('Role B', 'reuse-b'),
      ],
    },
  ]
  return { cases, changesData: true } satisfies EngineNativePlan
}

/** All identity operations are literal and occur exactly once. The shared
 * occurrence compiler owns only typed, bounded synthetic control flow. */
export function nativeSessionFlowTestPlan(): EngineNativePlan {
  const base = nativeSessionTestPlan()
  const make = (stepId: string, operationId: string, inputs: Record<string, string | number | boolean | string[]>) => ({
    stepId,
    operationId,
    version: '1' as const,
    inputs,
    action: { id: operationId, version: '1', definitionHash: 'sha256:' + 'a'.repeat(64) },
  })
  const event = (id: string, operationId: string, session: string) => make(id, operationId, { session })
  const role = (id: string, text: string) => make(id, 'browser.assertions.text', { target: '#role', text })
  const setup = [
    event('open-alice', op.open, 'alice'),
    event('auth-alice', op.authenticate, 'alice'),
    event('open-bob', op.open, 'bob'),
    event('auth-bob', op.authenticate, 'bob'),
    event('open-anonymous', op.open, 'guest'),
    event('switch-first-alice', op.switch, 'alice'),
  ]
  const body = [
    role('check-primary', 'Role A'),
    role('check-secondary', 'Role A'),
    event('switch-current-bob', op.switch, 'bob'),
    role('check-bob-repeat', 'Role B'),
    event('switch-anonymous', op.switch, 'guest'),
    make('open-account', 'browser.navigation.goto', { url: '/account' }),
    role('check-anonymous', 'Anonymous'),
    event('switch-last-alice', op.switch, 'alice'),
    role('check-alice-again', 'Role A'),
  ]
  const teardown = [
    event('close-anonymous', op.close, 'guest'),
    event('close-bob', op.close, 'bob'),
    event('close-alice', op.close, 'alice'),
  ]
  const ref = (stepId: string, id = stepId) => ({ kind: 'action' as const, id, stepId })
  return {
    changesData: true,
    cases: [
      {
        caseId: 'case-composed-identities',
        scenarioRevisionId: 'revision-composed-identities',
        title: 'Named identities follow typed branch and repeat evidence',
        sessions: [alice, bob, guest],
        steps: [...setup, ...body, ...teardown],
        flow: {
          version: 1,
          setup: setup.map(s => ref(s.stepId)),
          body: [
            {
              kind: 'parameters',
              id: 'synthetic-role-checks',
              rows: [
                { id: 'first', values: { primary: true, expected: 'Role A' } },
                { id: 'second', values: { primary: false, expected: 'Role A' } },
              ],
              children: [
                {
                  kind: 'if',
                  id: 'choose-assertion',
                  condition: { kind: 'reference', name: 'primary', source: 'binding', type: 'boolean' },
                  then: [
                    {
                      ...ref('check-primary'),
                      inputs: { text: { kind: 'reference', name: 'expected', source: 'binding', type: 'string' } },
                    },
                  ],
                  else: [
                    {
                      ...ref('check-secondary'),
                      inputs: { text: { kind: 'reference', name: 'expected', source: 'binding', type: 'string' } },
                    },
                  ],
                },
              ],
            },
            ref('switch-current-bob'),
            { kind: 'repeat', id: 'repeat-role-check', count: 2, children: [ref('check-bob-repeat')] },
            ...body.slice(4).map(s => ref(s.stepId)),
          ],
          teardown: teardown.map(s => ref(s.stepId)),
        },
      },
      base.cases[1],
    ],
  }
}
