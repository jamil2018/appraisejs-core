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
