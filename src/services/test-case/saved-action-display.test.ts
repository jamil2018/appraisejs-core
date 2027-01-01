import { describe, expect, it, vi } from 'vitest'
import { builtInStepDefinitions } from '../../../packages/cucumber-runtime/src/step-definitions/builtins'
import { toStepDefinitionOption } from '@/services/step-definition/step-definition-option'
import { displayInvocation, safeActionText } from '@/lib/action-invocation-display'
import { readSavedActionDisplays } from './saved-action-display'

const db = vi.hoisted(() => ({
  locator: { findMany: vi.fn() },
  stepDefinition: { findMany: vi.fn() },
}))
vi.mock('@/config/db-config', () => ({ default: db }))

const builtIn = (id: string) => toStepDefinitionOption(builtInStepDefinitions.find(row => row.identity.id === id)!)
const fill = builtIn('browser.forms.fill')
const goto = builtIn('browser.navigation.goto')

describe('saved Action display', () => {
  it('resolves the exact Action, handler and only typed project locator IDs without substituting a same-value string', async () => {
    const invocation = { step: fill.reference, inputs: { target: 'field', value: 'field' } }
    db.locator.findMany.mockResolvedValueOnce([{ id: 'field', name: 'Quantity', value: '#quantity' }])
    const result = await readSavedActionDisplays([{ id: 'one', invocationJson: JSON.stringify(invocation) }], 'shop')
    expect(db.locator.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ targetProjectId: 'shop', archivedAt: null, id: { in: ['field'] } }),
      }),
    )
    expect(result.one).toMatchObject({
      ...fill.reference,
      title: fill.title,
      handler: 'browser.forms.fill@1',
      signature: 'browser.forms.fill(target: locator, value: string)',
      parameters: [
        { name: 'target', type: 'locator', value: 'Quantity' },
        { name: 'value', type: 'string', value: 'field' },
      ],
    })
    expect(safeActionText('When I change quantity', result.one)).toBe('When I change quantity')
    expect(JSON.stringify(result)).not.toContain('#quantity')
    expect(db.stepDefinition.findMany).not.toHaveBeenCalled()
  })

  it('withholds credentials even when a benign locator label hides its sensitive selector', async () => {
    const invocation = { step: fill.reference, inputs: { target: 'field', value: 'private-123' } }
    db.locator.findMany.mockResolvedValueOnce([{ id: 'field', name: 'Login', value: 'input[type=password]' }])
    const result = await readSavedActionDisplays([{ id: 'one', invocationJson: JSON.stringify(invocation) }], 'account')
    expect(result.one?.withheld).toBe(true)
    expect(JSON.stringify(result)).not.toContain('private-123')
    expect(safeActionText('When I type private-123', result.one)).toBe('Step text hidden')
  })

  it('keeps proposed control names distinct from saved locator IDs and masks credential fields', async () => {
    const steps = ['Quantity', 'Password'].map(target => ({
      id: target,
      invocationJson: JSON.stringify({ step: fill.reference, inputs: { target, value: '123' } }),
    }))
    db.locator.findMany.mockClear()
    const display = await readSavedActionDisplays(steps, 'shop', 'proposed-names')
    expect(db.locator.findMany).not.toHaveBeenCalled()
    expect(display.Quantity?.parameters.map(input => input.value)).toEqual(['Quantity', '123'])
    expect(display.Password?.parameters.map(input => input.value)).toEqual(['Hidden value', 'Hidden value'])
    db.locator.findMany.mockResolvedValueOnce([])
    const missing = await readSavedActionDisplays(steps, 'shop')
    expect(missing.Quantity?.withheld).toBe(true)
  })

  it('never uses a newer reference or guesses a binding from a malformed invocation', async () => {
    const step = { ...goto.reference, definitionHash: 'sha256:' + 'a'.repeat(64) }
    db.stepDefinition.findMany.mockResolvedValueOnce([
      { id: step.id, version: step.version, definitionJson: 'not json' },
    ])
    const result = await readSavedActionDisplays(
      [
        { id: 'stale', invocationJson: JSON.stringify({ step, inputs: { url: 'private-path' } }) },
        { id: 'broken', invocationJson: '{bad' },
      ],
      'shop',
    )
    expect(result.stale).toMatchObject({ ...step, resolved: false, parameters: [] })
    expect(result.broken).toBeNull()
    expect(JSON.stringify(result)).not.toContain('private-path')
  })

  it.each([
    'https://name:pass@example.org/',
    '/shop?code=private',
    'https://example.org/#private',
    'Bearer PRIVATE',
    'vault://production',
  ])('masks private values in both the binding and sentence for %s', url => {
    const display = displayInvocation({ step: goto.reference, inputs: { url } }, [goto])
    expect(display.parameters[0].value).toBe('Hidden value')
    expect(safeActionText('Open ' + url, display)).toBe('Step text hidden')
  })

  it('withholds references and structured fields without revealing their contents', () => {
    const definition = {
      ...goto,
      inputs: [
        { name: 'account', type: 'environment-ref' as const, required: true },
        { name: 'payload', type: 'json' as const, required: true },
      ],
    }
    const display = displayInvocation(
      { step: definition.reference, inputs: { account: 'private-ref', payload: { secret: 'private-key' } } },
      [definition],
    )
    expect(display.parameters.map(row => row.value)).toEqual(['Hidden value', 'Hidden value'])
    expect(JSON.stringify(display)).not.toContain('private-')
  })
})

it('withholds dependent inputs for sealed selectors and protected proposed controls', async () => {
  const invocationJson = JSON.stringify({
    step: fill.reference,
    inputs: { target: 'operator-locator:' + 'a'.repeat(64), value: 'private-123' },
  })
  db.locator.findMany.mockResolvedValueOnce([])
  const saved = await readSavedActionDisplays([{ id: 'one', invocationJson }], 'shop')
  const proposed = await readSavedActionDisplays(
    [{ id: 'two', invocationJson, protectedTarget: true }],
    'shop',
    'proposed-names',
  )
  expect(saved.one?.withheld).toBe(true)
  expect(proposed.two?.withheld).toBe(true)
  expect(JSON.stringify([saved, proposed])).not.toContain('private-123')
})
