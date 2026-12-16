import { it, expect, vi, afterEach } from 'vitest'
import { accountReference, readAutomationAccount, saveAutomationAccount } from './automation-account'

const store = vi.hoisted(() => new Map<string, string>())
vi.mock('@napi-rs/keyring', () => ({
  Entry: class {
    key: string
    constructor(service: string, account: string) {
      this.key = service + account
    }
    getPassword() {
      return store.get(this.key) ?? null
    }
    setPassword(value: string) {
      store.set(this.key, value)
    }
  },
}))
const scope = { targetProjectId: 'project', environmentId: 'qa', baseUrl: 'https://fixture.invalid/' }
const pair = { username: 'sample-user', password: ' test! 演示 ' }
afterEach(() => {
  store.clear()
  vi.unstubAllGlobals()
})
it.each(['win32', 'darwin'])('creates one OS account scoped to this project, environment and URL on %s', platform => {
  vi.stubGlobal('process', new Proxy(process, { get: (p, k) => (k === 'platform' ? platform : Reflect.get(p, k)) }))
  expect(readAutomationAccount(scope)).toBeUndefined()
  saveAutomationAccount(scope, pair)
  expect([...store.keys()]).toEqual(['com.appraisejs.environment-automation.v1' + accountReference(scope)])
  expect(readAutomationAccount(scope)).toEqual(pair)
  expect(() => saveAutomationAccount(scope, { ...pair, password: 'different' })).toThrow()
  expect(readAutomationAccount(scope)).toEqual(pair)
  for (const change of [
    { targetProjectId: 'other' },
    { environmentId: 'other' },
    { baseUrl: 'https://other.invalid/' },
  ])
    expect(readAutomationAccount({ ...scope, ...change })).toBeUndefined()
})
it('does not fall back to plaintext storage', () => {
  vi.stubGlobal(
    'process',
    new Proxy(process, { get: (p, k) => (k === 'platform' ? 'unsupported' : Reflect.get(p, k)) }),
  )
  expect(() => saveAutomationAccount(scope, pair)).toThrow('Could not create')
  expect(store.size).toBe(0)
})
