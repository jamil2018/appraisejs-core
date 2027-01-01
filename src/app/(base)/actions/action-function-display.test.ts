import { describe, expect, it } from 'vitest'
import { exampleUsage, functionName, functionReturnType, functionSignature } from './action-function-display'

describe('Action function presentation', () => {
  it('keeps an authored function name and reports optional parameters and named outputs', () => {
    const definition = {
      title: 'checkPrice',
      reference: { id: 'custom.check-price' },
      inputs: [
        { name: 'product', type: 'string', required: true },
        { name: 'threshold', type: 'number', required: false },
      ],
      outputs: [{ name: 'actual', type: 'number' }],
    }
    expect(functionName(definition)).toBe('checkPrice')
    expect(functionSignature(definition)).toBe(
      'checkPrice(input: { product: string, threshold?: number }): { actual: number }',
    )
    expect(exampleUsage(definition)).toBe('const result = await checkPrice({ product: "<product>" })')
  })

  it('uses generated placeholders even when a caller supplies sensitive sample values', () => {
    const definition = {
      title: 'Send API DELETE',
      reference: { id: 'api.request.delete' },
      inputs: [
        { name: 'path', type: 'string', required: true, defaultValue: 'private-value' },
        { name: 'query', type: 'json', required: true },
      ],
      outputs: [],
    }
    expect(functionName(definition)).toBe('sendApiDelete')
    expect(functionReturnType(definition)).toBe('void')
    expect(exampleUsage(definition)).toBe('await sendApiDelete({ path: "/items/42", query: {} })')
    expect(exampleUsage(definition)).not.toContain('private-value')
  })
})
